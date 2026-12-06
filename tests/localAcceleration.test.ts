import { describe, expect, it, vi } from "vitest";
import { PILOT_NORMAL_ACCELERATION, readPilotG } from "../src/gForce";
import {
  buildLocalAccelerationViewModel,
  compareLocalAccelerationToVelocityChange,
  computeLocalAcceleration,
  createLocalAccelerationSampler,
  createVerticalAccelerationTelemetry,
  formatHorizontalG,
  formatSignedVerticalG,
  LOCAL_ACCELERATION_PROPERTIES,
  readLocalAcceleration,
  rotateFrdToNed,
  STANDARD_GRAVITY_FPS2,
  STANDARD_GRAVITY_MPS2,
  UNAVAILABLE_ACCELERATION_TEXT,
  unavailableLocalAcceleration,
  type LocalAccelerationPropertyBatch,
  type LocalAccelerationSamplerSdk,
} from "../src/localAcceleration";

const DEG = Math.PI / 180;

function makeBatchSdk(
  values: Readonly<Record<string, number>>,
  options: { missing?: readonly string[]; failOnceThenReload?: Readonly<Record<string, number>> } = {},
): {
  sdk: LocalAccelerationSamplerSdk;
  readSpy: ReturnType<typeof vi.fn>;
  disposeSpy: ReturnType<typeof vi.fn>;
} {
  let currentValues = { ...values };
  let failNext = options.failOnceThenReload !== undefined;
  const missingSet = new Set(options.missing ?? []);
  const readSpy = vi.fn();
  const disposeSpy = vi.fn();

  const sdk: LocalAccelerationSamplerSdk = {
    getPropertyValue: (path: string) => currentValues[path] ?? 0,
    createPropertyBatch: (paths: readonly string[]) => {
      const missing = paths.filter(path => missingSet.has(path) || !(path in currentValues));
      const batch: LocalAccelerationPropertyBatch = {
        missing,
        read(target: Float64Array) {
          readSpy();
          if (failNext) {
            failNext = false;
            currentValues = { ...options.failOnceThenReload! };
            throw new Error("Batch disposed on model reload");
          }
          for (let i = 0; i < paths.length; i += 1) {
            target[i] = currentValues[paths[i]!]!;
          }
          return target;
        },
        dispose: disposeSpy,
      };
      return batch;
    },
  };
  return { sdk, readSpy, disposeSpy };
}

describe("pure CG local acceleration rotation and gravity compensation", () => {
  it("reports 0 vertical and 0 horizontal acceleration in level steady flight at any heading", () => {
    for (const yawDeg of [0, 37, 90, 180, -125]) {
      const sample = computeLocalAcceleration({
        nxG: 0,
        nyG: 0,
        nzG: 1,
        rollRad: 0,
        pitchRad: 0,
        yawRad: yawDeg * DEG,
        localGravityG: 1,
      });
      expect(sample).not.toBeNull();
      expect(sample!.specificForceFrdG).toEqual([0, 0, -1]);
      expect(sample!.specificForceNedG[2]).toBeCloseTo(-1, 12);
      expect(sample!.verticalG).toBeCloseTo(0, 12);
      expect(sample!.verticalMps2).toBeCloseTo(0, 12);
      expect(sample!.horizontalG).toBeCloseTo(0, 12);
      expect(sample!.horizontalMps2).toBeCloseTo(0, 12);
    }
  });

  it("accounts for non-standard local gravity (e.g. high altitude) rather than hardcoding 1 g0", () => {
    const gLocalFps2 = 32.05; // ~0.99614 g0 at high altitude
    const gLocalG = gLocalFps2 / STANDARD_GRAVITY_FPS2;
    const level = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: gLocalG,
      rollRad: 0,
      pitchRad: 0,
      yawRad: 0,
      localGravityFps2: gLocalFps2,
    });
    expect(level).not.toBeNull();
    expect(level!.localGravityG).toBeCloseTo(gLocalG, 12);
    expect(level!.verticalG).toBeCloseTo(0, 12);
    expect(level!.horizontalG).toBeCloseTo(0, 12);

    // At 1.000 standard g0 specific force where local gravity is lower, net vertical is slightly upward.
    const slightUp = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 1,
      rollRad: 0,
      pitchRad: 0,
      yawRad: 0,
      localGravityFps2: gLocalFps2,
    });
    expect(slightUp!.verticalG).toBeCloseTo(1 - gLocalG, 12);
    expect(slightUp!.verticalG).toBeGreaterThan(0.003);
  });

  it("reports positive signed vertical acceleration during upward pull and negative during downward push", () => {
    const pull = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 2.5,
      rollRad: 0,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    });
    expect(pull!.verticalG).toBeCloseTo(1.5, 12);
    expect(pull!.verticalMps2).toBeCloseTo(1.5 * STANDARD_GRAVITY_MPS2, 10);
    expect(pull!.horizontalG).toBeCloseTo(0, 12);

    const zeroGPush = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 0,
      rollRad: 0,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    });
    expect(zeroGPush!.verticalG).toBeCloseTo(-1.0, 12);
    expect(zeroGPush!.verticalMps2).toBeCloseTo(-STANDARD_GRAVITY_MPS2, 10);
    expect(zeroGPush!.horizontalG).toBeCloseTo(0, 12);

    const negativeGPush = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: -0.75,
      rollRad: 0,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    });
    expect(negativeGPush!.verticalG).toBeCloseTo(-1.75, 12);
    expect(negativeGPush!.horizontalG).toBeCloseTo(0, 12);
  });

  it("reports near 0 vertical and ~1.732 g horizontal in a coordinated 60-degree bank at 2 g normal", () => {
    const expectedHorizontal = Math.sqrt(3); // 2 * sin(60 deg) ≈ 1.7320508...
    for (const bankDeg of [60, -60]) {
      for (const yawDeg of [0, 45, 137, 270]) {
        const sample = computeLocalAcceleration({
          nxG: 0,
          nyG: 0,
          nzG: 2,
          rollRad: bankDeg * DEG,
          pitchRad: 0,
          yawRad: yawDeg * DEG,
          localGravityG: 1,
        });
        expect(sample).not.toBeNull();
        expect(sample!.verticalG).toBeCloseTo(0, 12);
        expect(sample!.horizontalG).toBeCloseTo(expectedHorizontal, 12);
        expect(sample!.horizontalG).toBeCloseTo(1.732, 3);
      }
    }

    // Specifically verify direction: right 60° bank while heading North accelerates East (+E).
    const rightTurnNorth = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 2,
      rollRad: 60 * DEG,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    })!;
    expect(rightTurnNorth.netNedG[0]).toBeCloseTo(0, 12);
    expect(rightTurnNorth.netNedG[1]).toBeCloseTo(expectedHorizontal, 12);
    expect(rightTurnNorth.netNedG[2]).toBeCloseTo(0, 12);
  });

  it("handles pitched steady climb and inverted level flight consistently with FRD->NED rotation", () => {
    // 30° nose-up steady flight: specific force balances gravity vertically => Nx = sin(30°), Nz = cos(30°).
    const pitchRad = 30 * DEG;
    const steadyClimb = computeLocalAcceleration({
      nxG: Math.sin(pitchRad),
      nyG: 0,
      nzG: Math.cos(pitchRad),
      rollRad: 0,
      pitchRad,
      yawRad: 25 * DEG,
      localGravityG: 1,
    })!;
    expect(steadyClimb.verticalG).toBeCloseTo(0, 12);
    expect(steadyClimb.horizontalG).toBeCloseTo(0, 12);

    // Inverted level flight (180° roll, -1 g normal load): net acceleration is 0 vertical, 0 horizontal.
    const invertedLevel = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: -1,
      rollRad: Math.PI,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    })!;
    expect(invertedLevel.verticalG).toBeCloseTo(0, 12);
    expect(invertedLevel.horizontalG).toBeCloseTo(0, 12);

    // Sanity check pure FRD->NED rotation for 90° nose up: forward (+X) maps to Up (-D).
    const noseUp = rotateFrdToNed([1, 0, 0], 0, Math.PI / 2, 0);
    expect(noseUp[0]).toBeCloseTo(0, 12);
    expect(noseUp[1]).toBeCloseTo(0, 12);
    expect(noseUp[2]).toBeCloseTo(-1, 12);
  });

  it("returns null on non-finite inputs or negative gravity instead of fabricating zero", () => {
    expect(computeLocalAcceleration({
      nxG: Number.NaN, nyG: 0, nzG: 1, rollRad: 0, pitchRad: 0, yawRad: 0,
    })).toBeNull();
    expect(computeLocalAcceleration({
      nxG: 0, nyG: 0, nzG: Number.POSITIVE_INFINITY, rollRad: 0, pitchRad: 0, yawRad: 0,
    })).toBeNull();
    expect(computeLocalAcceleration({
      nxG: 0, nyG: 0, nzG: 1, rollRad: 0, pitchRad: 0, yawRad: 0, localGravityG: -1,
    })).toBeNull();
  });
});

describe("JSBSim physics-boundary sampler and missing-data distinction", () => {
  const LEVEL_PROPS: Record<string, number> = {
    "accelerations/Nx": 0,
    "accelerations/Ny": 0,
    "accelerations/Nz": 1,
    "attitude/phi-rad": 0,
    "attitude/theta-rad": 0,
    "attitude/psi-rad": 0,
    "accelerations/gravity-ft_sec2": STANDARD_GRAVITY_FPS2,
  };

  it("reads Nx, Ny, Nz, orientation, and local gravity together in a single batch read", () => {
    const { sdk, readSpy, disposeSpy } = makeBatchSdk({
      ...LEVEL_PROPS,
      "accelerations/Nz": 2,
      "attitude/phi-rad": 60 * DEG,
      "attitude/psi-rad": 90 * DEG,
    });
    const sampler = createLocalAccelerationSampler(sdk);
    const reading = sampler.read();
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(reading.available).toBe(true);
    if (reading.available) {
      expect(reading.sample.verticalG).toBeCloseTo(0, 12);
      expect(reading.sample.horizontalG).toBeCloseTo(Math.sqrt(3), 12);
    }
    sampler.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(() => sampler.read()).toThrow(/disposed/i);
  });

  it("reports missing required properties distinctly from valid zero readings", () => {
    const partialValues = { ...LEVEL_PROPS };
    delete partialValues["accelerations/Nz"];
    delete partialValues["attitude/phi-rad"];
    const { sdk, readSpy } = makeBatchSdk(partialValues);

    const reading = readLocalAcceleration(sdk);
    expect(readSpy).not.toHaveBeenCalled();
    expect(reading.available).toBe(false);
    if (!reading.available) {
      expect(reading.reason).toBe("missing-properties");
      expect(reading.missingProperties).toEqual(["accelerations/Nz", "attitude/phi-rad"]);
      expect(reading.sample).toBeNull();
    }
  });

  it("probes via getPropertyCatalog and hasProperty when createPropertyBatch is absent", () => {
    const catalogSdk: LocalAccelerationSamplerSdk = {
      getPropertyValue: path => LEVEL_PROPS[path] ?? 0,
      getPropertyCatalog: () =>
        LOCAL_ACCELERATION_PROPERTIES.filter(p => p !== "accelerations/gravity-ft_sec2").map(p => `${p} (R)`),
    };
    const missingGravity = readLocalAcceleration(catalogSdk);
    expect(missingGravity.available).toBe(false);
    if (!missingGravity.available) {
      expect(missingGravity.reason).toBe("missing-properties");
      expect(missingGravity.missingProperties).toEqual(["accelerations/gravity-ft_sec2"]);
    }

    const fullHasPropertySdk: LocalAccelerationSamplerSdk = {
      getPropertyValue: path => LEVEL_PROPS[path] ?? 0,
      hasProperty: path => path in LEVEL_PROPS,
    };
    const valid = readLocalAcceleration(fullHasPropertySdk);
    expect(valid.available).toBe(true);
    if (valid.available) {
      expect(valid.sample.verticalG).toBe(0);
      expect(valid.sample.horizontalG).toBe(0);
    }
  });

  it("refuses to mistake an unprobed bare reader for valid zero readings by default", () => {
    const bareZeroSdk: LocalAccelerationSamplerSdk = {
      getPropertyValue: () => 0,
    };
    const reading = readLocalAcceleration(bareZeroSdk);
    expect(reading.available).toBe(false);
    if (!reading.available) {
      expect(reading.reason).toBe("unprobed-reader");
      expect(reading.sample).toBeNull();
    }
  });

  it("flags non-finite readings explicitly rather than defaulting to zero", () => {
    const { sdk } = makeBatchSdk({
      ...LEVEL_PROPS,
      "accelerations/Nx": Number.NaN,
    });
    const reading = readLocalAcceleration(sdk);
    expect(reading.available).toBe(false);
    if (!reading.available) {
      expect(reading.reason).toBe("non-finite");
      expect(reading.invalidProperties).toEqual(["accelerations/Nx"]);
    }
  });

  it("re-probes and recovers cleanly when JSBSim invalidates a batch on model reload", () => {
    const { sdk } = makeBatchSdk(LEVEL_PROPS, {
      failOnceThenReload: {
        ...LEVEL_PROPS,
        "accelerations/Nz": 1.5,
      },
    });
    const sampler = createLocalAccelerationSampler(sdk);
    const reading = sampler.read();
    expect(reading.available).toBe(true);
    if (reading.available) {
      expect(reading.sample.verticalG).toBeCloseTo(0.5, 12);
    }
    sampler.dispose();
  });
});

describe("local velocity change cross-check", () => {
  it("matches finite-difference local NED velocity change across level, vertical, and 60° banked motion", () => {
    const dt = 1 / 60;

    // 1. Coordinated 60° right bank heading North: a_NED = [0, +sqrt(3)*g0, 0].
    const banked = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 2,
      rollRad: 60 * DEG,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    })!;
    const v0: readonly [number, number, number] = [200, 0, 0];
    const v1: readonly [number, number, number] = [
      200 + banked.netNedMps2[0] * dt,
      0 + banked.netNedMps2[1] * dt,
      0 + banked.netNedMps2[2] * dt,
    ];
    const cmpBank = compareLocalAccelerationToVelocityChange(v0, v1, dt, banked)!;
    expect(cmpBank.velocityVerticalG).toBeCloseTo(0, 12);
    expect(cmpBank.velocityHorizontalG).toBeCloseTo(Math.sqrt(3), 12);
    expect(cmpBank.verticalDiffG).toBeCloseTo(0, 12);
    expect(cmpBank.horizontalDiffG).toBeCloseTo(0, 12);

    // 2. Downward acceleration (-1 g): vDown increases by +g0 * dt.
    const push = computeLocalAcceleration({
      nxG: 0,
      nyG: 0,
      nzG: 0,
      rollRad: 0,
      pitchRad: 0,
      yawRad: 0,
      localGravityG: 1,
    })!;
    const cmpPush = compareLocalAccelerationToVelocityChange(
      [150, 0, 0],
      [150, 0, STANDARD_GRAVITY_MPS2 * dt],
      dt,
      push,
    )!;
    expect(cmpPush.velocityVerticalG).toBeCloseTo(-1, 12);
    expect(cmpPush.verticalDiffG).toBeCloseTo(0, 12);
    expect(cmpPush.horizontalDiffG).toBeCloseTo(0, 12);
  });
});

describe("controller vertical-acceleration telemetry contract and display formatting", () => {
  it("populates requested, feasible, and measured vertical acceleration from the same snapshot and preserves missing vs zero", () => {
    const levelReading = {
      available: true as const,
      sample: computeLocalAcceleration({
        nxG: 0,
        nyG: 0,
        nzG: 1,
        rollRad: 0,
        pitchRad: 0,
        yawRad: 0,
        localGravityG: 1,
      })!,
    };
    const levelTelemetry = createVerticalAccelerationTelemetry({
      reading: levelReading,
      requestedVerticalG: 0,
      feasibleVerticalG: 0,
      minFeasibleVerticalG: -2.0,
      maxFeasibleVerticalG: 6.0,
      pilotG: 1.0,
    });
    expect(levelTelemetry).toEqual({
      requestedVerticalG: 0,
      feasibleVerticalG: 0,
      measuredVerticalG: 0,
      measuredHorizontalG: 0,
      minFeasibleVerticalG: -2.0,
      maxFeasibleVerticalG: 6.0,
      pilotG: 1.0,
    });

    const missingTelemetry = createVerticalAccelerationTelemetry({
      reading: unavailableLocalAcceleration("missing-properties", ["accelerations/Nz"]),
      requestedVerticalG: 1.5,
      feasibleVerticalG: 1.2,
    });
    expect(missingTelemetry.requestedVerticalG).toBe(1.5);
    expect(missingTelemetry.feasibleVerticalG).toBe(1.2);
    expect(missingTelemetry.measuredVerticalG).toBeNull();
    expect(missingTelemetry.measuredHorizontalG).toBeNull();
  });

  it("formats signed vertical and unsigned horizontal values, keeping missing data distinct from zero", () => {
    expect(formatSignedVerticalG(0)).toBe("+0.00 g");
    expect(formatSignedVerticalG(-0.001)).toBe("+0.00 g");
    expect(formatSignedVerticalG(1.254)).toBe("+1.25 g");
    expect(formatSignedVerticalG(-0.804)).toBe("-0.80 g");
    expect(formatSignedVerticalG(null)).toBe(UNAVAILABLE_ACCELERATION_TEXT);
    expect(formatSignedVerticalG(Number.NaN)).toBe(UNAVAILABLE_ACCELERATION_TEXT);

    expect(formatHorizontalG(0)).toBe("0.00 g");
    expect(formatHorizontalG(Math.sqrt(3))).toBe("1.73 g");
    expect(formatHorizontalG(-0.5)).toBe(UNAVAILABLE_ACCELERATION_TEXT);
    expect(formatHorizontalG(null)).toBe(UNAVAILABLE_ACCELERATION_TEXT);

    const missingVm = buildLocalAccelerationViewModel(null);
    expect(missingVm.available).toBe(false);
    expect(missingVm.verticalText).toBe("—");
    expect(missingVm.horizontalText).toBe("—");
    expect(missingVm.verticalG).toBeNull();
    expect(missingVm.horizontalG).toBeNull();

    const zeroVm = buildLocalAccelerationViewModel({
      available: true,
      sample: computeLocalAcceleration({
        nxG: 0, nyG: 0, nzG: 1, rollRad: 0, pitchRad: 0, yawRad: 0,
      })!,
    });
    expect(zeroVm.available).toBe(true);
    expect(zeroVm.verticalText).toBe("+0.00 g");
    expect(zeroVm.horizontalText).toBe("0.00 g");
    expect(zeroVm.verticalG).toBe(0);
    expect(zeroVm.horizontalG).toBe(0);
  });

  it("keeps Pilot G strictly on the seat-sensor property independent of CG accelerations", () => {
    const reader = {
      getPropertyValue: (property: string) => {
        if (property === PILOT_NORMAL_ACCELERATION) return -3.2; // +3.2 g at pilot seat
        if (property === "accelerations/Nz") return 1.0; // different CG Nz
        return 0;
      },
    };
    expect(readPilotG(reader)).toBeCloseTo(3.2, 12);
  });
});
