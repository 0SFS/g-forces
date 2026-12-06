/**
 * Pure CG local-acceleration math, JSBSim physics-boundary sampler,
 * velocity-change cross-check, display formatting, and vertical-acceleration
 * controller telemetry contract.
 *
 * Frame & sign conventions (matching JSBSim `FGAuxiliary` / `FGPropagate`):
 * - Body CG specific force in FRD (Forward, Right, Down): `[Nx, Ny, -Nz]` in
 *   standard `g0` units (`accelerations/Nx`, `accelerations/Ny`,
 *   `accelerations/Nz`), where `Nz` is positive UP along body `-Z` (`+1` in
 *   level steady flight).
 * - Attitude Euler angles `[phi, theta, psi]` (`attitude/phi-rad`,
 *   `attitude/theta-rad`, `attitude/psi-rad`) follow the aerospace 3-2-1
 *   (yaw, pitch, roll) sequence from local NED to body FRD (`Tl2b`). Rotating
 *   body FRD to local NED applies `Tb2l = Tl2b^T`.
 * - Local gravitational acceleration magnitude (`accelerations/gravity-ft_sec2`)
 *   acts along local `+Down` (`+localGravityG` in NED Down, equivalently signed
 *   `-localGravityG` along local `+Up`).
 * - Net local vertical acceleration (positive UP):
 *     `verticalG = -specificForceNedG[2] + (-localGravityG)`
 *   Level steady flight yields `0`; upward acceleration is positive; downward
 *   acceleration is negative.
 * - Net local horizontal acceleration magnitude (non-negative, downward gravity
 *   only):
 *     `horizontalG = hypot(specificForceNedG[0], specificForceNedG[1])`
 *   Level steady flight yields `0`; a coordinated 60° level bank at `2 g`
 *   normal yields `~0` vertical and `~1.732 g` horizontal.
 *
 * Rotating-earth & curved-earth terms:
 * In JSBSim's rotating WGS84 equations of motion (`FGAccelerations::CalculateUVWdot`),
 * the local NED velocity derivative is:
 *   `dv_NED / dt = f_NED + g_local - 2 * (omega_e x v_NED) - omega_e x (omega_e x r) - omega_{l/e} x v_NED`
 * This sampler intentionally reports the non-rotating local-tangent net
 * acceleration `f_NED + g_local` (with downward local gravity only) so the
 * building-block fixture and pitch-law feedback match local specific force less
 * local gravity without requiring planetary ephemeris state. In the atmospheric
 * operating envelope (<= 650 kt), the omitted Coriolis (`<= 0.005 g`), Earth
 * centripetal (`<= 0.0035 g`), and curved-earth transport (`<= 0.002 g`) terms
 * produce a bounded residual below ~0.01 g when cross-checked against
 * `delta(v_NED) / dt`.
 *
 * Separation from Pilot G:
 * Pilot-seat load (`accelerations/n-pilot-z-norm` in `gForce.ts`) remains the
 * sole signal for the HUD G indicator, vision dimming, and G-LOC passout.
 */

/** Standard gravity in m/s² (ISA 1976 / JSBSim `FGInertial::gAccelReference`). */
export const STANDARD_GRAVITY_MPS2 = 9.80665;

/** Exact international foot in metres. */
export const METERS_PER_FOOT = 0.3048;

/** Standard gravity in ft/s² (`9.80665 / 0.3048 ≈ 32.174048556430446`), matching JSBSim. */
export const STANDARD_GRAVITY_FPS2 = STANDARD_GRAVITY_MPS2 / METERS_PER_FOOT;

/**
 * JSBSim CG specific-force, attitude, and local-gravity properties read
 * together in a single snapshot at an accepted physics step boundary.
 */
export const LOCAL_ACCELERATION_PROPERTIES = [
  "accelerations/Nx",
  "accelerations/Ny",
  "accelerations/Nz",
  "attitude/phi-rad",
  "attitude/theta-rad",
  "attitude/psi-rad",
  "accelerations/gravity-ft_sec2",
] as const;

export type LocalAccelerationProperty = (typeof LOCAL_ACCELERATION_PROPERTIES)[number];

/** JSBSim local NED velocity properties used for velocity-change cross-checks. */
export const LOCAL_VELOCITY_NED_PROPERTIES = [
  "velocities/v-north-fps",
  "velocities/v-east-fps",
  "velocities/v-down-fps",
] as const;

export type LocalVelocityNedProperty = (typeof LOCAL_VELOCITY_NED_PROPERTIES)[number];

const IDX_NX = 0;
const IDX_NY = 1;
const IDX_NZ = 2;
const IDX_PHI = 3;
const IDX_THETA = 4;
const IDX_PSI = 5;
const IDX_GRAVITY_FPS2 = 6;

/** Display placeholder when local acceleration data is missing/unavailable (distinct from 0). */
export const UNAVAILABLE_ACCELERATION_TEXT = "—";

export interface CgLocalAccelerationInput {
  /** CG specific force along body +X (forward) in standard g0 (`accelerations/Nx`). */
  readonly nxG: number;
  /** CG specific force along body +Y (right) in standard g0 (`accelerations/Ny`). */
  readonly nyG: number;
  /** CG specific force along body -Z (normal/up) in standard g0 (`accelerations/Nz`, +1 level). */
  readonly nzG: number;
  /** Roll angle φ (positive right wing down), rad (`attitude/phi-rad`). */
  readonly rollRad: number;
  /** Pitch angle θ (positive nose up), rad (`attitude/theta-rad`). */
  readonly pitchRad: number;
  /** True heading ψ (positive clockwise from North), rad (`attitude/psi-rad`). */
  readonly yawRad: number;
  /**
   * Local gravitational acceleration magnitude in standard g0 units (>= 0).
   * Signed gravitational acceleration along local +Up is `-localGravityG`.
   * When omitted (together with `localGravityFps2` and `localGravityMps2`),
   * defaults to `1` (`STANDARD_GRAVITY_MPS2`).
   */
  readonly localGravityG?: number;
  /** Local gravitational acceleration magnitude in ft/s² (`accelerations/gravity-ft_sec2`). */
  readonly localGravityFps2?: number;
  /** Local gravitational acceleration magnitude in m/s² (>= 0). */
  readonly localGravityMps2?: number;
}

export interface LocalAccelerationSample {
  /** Body-frame FRD CG specific force `[Nx, Ny, -Nz]` in standard g0 units. */
  readonly specificForceFrdG: readonly [forward: number, right: number, down: number];
  /** Local NED CG specific force `Tb2l * [Nx, Ny, -Nz]` in standard g0 units. */
  readonly specificForceNedG: readonly [north: number, east: number, down: number];
  /** Local gravitational acceleration magnitude in standard g0 units (>= 0). */
  readonly localGravityG: number;
  /** Local gravitational acceleration magnitude in m/s² (>= 0). */
  readonly localGravityMps2: number;
  /** Net local NED acceleration `[aNorth, aEast, aDown]` in standard g0 units. */
  readonly netNedG: readonly [north: number, east: number, down: number];
  /** Net local NED acceleration `[aNorth, aEast, aDown]` in m/s². */
  readonly netNedMps2: readonly [north: number, east: number, down: number];
  /** Signed net vertical acceleration (positive UP) in standard g0 units (`0` in steady level flight). */
  readonly verticalG: number;
  /** Signed net vertical acceleration (positive UP) in m/s². */
  readonly verticalMps2: number;
  /** Net horizontal acceleration magnitude (non-negative) in standard g0 units. */
  readonly horizontalG: number;
  /** Net horizontal acceleration magnitude (non-negative) in m/s². */
  readonly horizontalMps2: number;
  /** Attitude `[rollRad, pitchRad, yawRad]` sampled at the same boundary. */
  readonly attitudeRad: readonly [roll: number, pitch: number, yaw: number];
}

export type LocalAccelerationUnavailableReason =
  | "missing-properties"
  | "non-finite"
  | "unprobed-reader"
  | "unavailable";

export interface AvailableLocalAccelerationReading {
  readonly available: true;
  readonly sample: LocalAccelerationSample;
}

export interface UnavailableLocalAccelerationReading {
  readonly available: false;
  readonly reason: LocalAccelerationUnavailableReason;
  readonly missingProperties: readonly string[];
  readonly invalidProperties: readonly string[];
  readonly sample: null;
}

/**
 * Discriminated snapshot emitted by the CG local-acceleration sampler at each
 * accepted physics step boundary. Missing/unavailable data is explicitly
 * represented by `available: false` and never collapsed to `0`.
 */
export type LocalAccelerationReading =
  | AvailableLocalAccelerationReading
  | UnavailableLocalAccelerationReading;

export interface LocalAccelerationPropertyBatch {
  readonly missing?: readonly string[];
  read(target: Float64Array): Float64Array | void;
  dispose(): void;
}

/** Minimal duck-typed JSBSim SDK interface required by the physics-boundary sampler. */
export interface LocalAccelerationSamplerSdk {
  getPropertyValue(property: string): number;
  createPropertyBatch?(
    paths: readonly string[],
    options?: { create?: boolean },
  ): LocalAccelerationPropertyBatch;
  getPropertyCatalog?(): readonly string[];
  hasProperty?(property: string): boolean;
}

export interface LocalAccelerationSamplerOptions {
  /**
   * When true, permits reading via `getPropertyValue` even if the reader does
   * not expose `createPropertyBatch`, `getPropertyCatalog`, or `hasProperty`.
   * Defaults to `false` so missing properties on an unprobed JSBSim reader can
   * never silently evaluate to `0`.
   */
  readonly allowUnprobedReader?: boolean;
}

/** Physics-boundary port handed to the integration owner to sample CG local acceleration. */
export interface LocalAccelerationSampler {
  readonly properties: readonly LocalAccelerationProperty[];
  /**
   * Reads `Nx`, `Ny`, `Nz`, attitude (`phi`, `theta`, `psi`), and local gravity
   * together at the current physics boundary.
   */
  read(): LocalAccelerationReading;
  dispose(): void;
}

export interface LocalAccelerationVelocityComparison {
  readonly dtSec: number;
  /** Finite-difference local NED acceleration `(v1 - v0) / dtSec`, in m/s². */
  readonly velocityDeltaNedMps2: readonly [north: number, east: number, down: number];
  /** Finite-difference signed vertical acceleration `-(vD1 - vD0) / dtSec`, in m/s². */
  readonly velocityVerticalMps2: number;
  /** Finite-difference signed vertical acceleration, in standard g0 units. */
  readonly velocityVerticalG: number;
  /** Finite-difference horizontal acceleration magnitude `hypot(aN, aE)`, in m/s². */
  readonly velocityHorizontalMps2: number;
  /** Finite-difference horizontal acceleration magnitude, in standard g0 units. */
  readonly velocityHorizontalG: number;
  /** Step-averaged sampled net NED acceleration, in m/s². */
  readonly sampledNedMps2: readonly [north: number, east: number, down: number];
  /** Step-averaged sampled signed vertical acceleration, in standard g0 units. */
  readonly sampledVerticalG: number;
  /** Step-averaged sampled horizontal acceleration magnitude, in standard g0 units. */
  readonly sampledHorizontalG: number;
  /** Residual `sampledNedMps2 - velocityDeltaNedMps2`, in m/s². */
  readonly nedDiffMps2: readonly [north: number, east: number, down: number];
  /** Residual `sampledVerticalG - velocityVerticalG`, in standard g0 units. */
  readonly verticalDiffG: number;
  /** Residual `sampledHorizontalG - velocityHorizontalG`, in standard g0 units. */
  readonly horizontalDiffG: number;
  /** Residual `verticalDiffG * STANDARD_GRAVITY_MPS2`, in m/s². */
  readonly verticalDiffMps2: number;
  /** Residual `horizontalDiffG * STANDARD_GRAVITY_MPS2`, in m/s². */
  readonly horizontalDiffMps2: number;
}

/**
 * Controller telemetry contract for earth-relative vertical acceleration.
 *
 * Uses the same accepted-step CG local-acceleration snapshot shown in the
 * G-forces tab. `null` denotes missing/unavailable data, distinct from `0`.
 */
export interface VerticalAccelerationTelemetry {
  /** Requested signed local vertical acceleration (positive UP), in standard g0 (`null` if unavailable). */
  readonly requestedVerticalG: number | null;
  /** Feasible/limited signed local vertical acceleration target (positive UP), in standard g0 (`null` if unavailable). */
  readonly feasibleVerticalG: number | null;
  /** Measured CG signed net vertical acceleration from the accepted-step snapshot (positive UP), in standard g0 (`null` if unavailable). */
  readonly measuredVerticalG: number | null;
  /** Measured CG horizontal acceleration magnitude from the same snapshot (>= 0), in standard g0 (`null` if unavailable). */
  readonly measuredHorizontalG: number | null;
  /** Optional lower feasible bound on signed vertical acceleration, in standard g0 (`null` if unavailable). */
  readonly minFeasibleVerticalG?: number | null;
  /** Optional upper feasible bound on signed vertical acceleration, in standard g0 (`null` if unavailable). */
  readonly maxFeasibleVerticalG?: number | null;
  /** Seat-sensor Pilot G kept separate for display/trace comparison (`null` if unavailable). */
  readonly pilotG?: number | null;
}

export interface VerticalAccelerationTelemetryInput {
  readonly reading?: LocalAccelerationReading | null;
  readonly requestedVerticalG?: number | null;
  readonly feasibleVerticalG?: number | null;
  readonly minFeasibleVerticalG?: number | null;
  readonly maxFeasibleVerticalG?: number | null;
  readonly pilotG?: number | null;
}

/** Read-only view model rendered by the G-forces tab local-acceleration row. */
export interface LocalAccelerationViewModel {
  readonly available: boolean;
  readonly verticalText: string;
  readonly horizontalText: string;
  readonly verticalG: number | null;
  readonly horizontalG: number | null;
  readonly unavailableReason: LocalAccelerationUnavailableReason | null;
}

function cleanZero(value: number): number {
  return Object.is(value, -0) || value === 0 ? 0 : value;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? cleanZero(value) : null;
}

function normalizePropertyPath(path: string): string {
  return path.trim().replace(/^\/+/, "").replace(/\[0\]/g, "");
}

function parseCatalogPath(entry: string): string {
  return normalizePropertyPath(entry.trim().replace(/\s+\([RW]+\)$/, ""));
}

/** Constructs an explicit unavailable reading (distinct from a valid zero reading). */
export function unavailableLocalAcceleration(
  reason: LocalAccelerationUnavailableReason = "unavailable",
  missingProperties: readonly string[] = [],
  invalidProperties: readonly string[] = [],
): UnavailableLocalAccelerationReading {
  return {
    available: false,
    reason,
    missingProperties: [...missingProperties],
    invalidProperties: [...invalidProperties],
    sample: null,
  };
}

/**
 * Rotates a vector from body FRD (Forward, Right, Down) into local NED
 * (North, East, Down) using the 3-2-1 ZYX Euler rotation `Tb2l = Tl2b^T`.
 */
export function rotateFrdToNed(
  frd: readonly [forward: number, right: number, down: number],
  rollRad: number,
  pitchRad: number,
  yawRad: number,
): readonly [north: number, east: number, down: number] {
  const cPhi = Math.cos(rollRad);
  const sPhi = Math.sin(rollRad);
  const cTheta = Math.cos(pitchRad);
  const sTheta = Math.sin(pitchRad);
  const cPsi = Math.cos(yawRad);
  const sPsi = Math.sin(yawRad);

  const fx = frd[0];
  const fy = frd[1];
  const fz = frd[2];

  const r00 = cTheta * cPsi;
  const r01 = sPhi * sTheta * cPsi - cPhi * sPsi;
  const r02 = cPhi * sTheta * cPsi + sPhi * sPsi;

  const r10 = cTheta * sPsi;
  const r11 = sPhi * sTheta * sPsi + cPhi * cPsi;
  const r12 = cPhi * sTheta * sPsi - sPhi * cPsi;

  const r20 = -sTheta;
  const r21 = sPhi * cTheta;
  const r22 = cPhi * cTheta;

  return [
    cleanZero(r00 * fx + r01 * fy + r02 * fz),
    cleanZero(r10 * fx + r11 * fy + r12 * fz),
    cleanZero(r20 * fx + r21 * fy + r22 * fz),
  ];
}

function resolveLocalGravityG(input: CgLocalAccelerationInput): number | null {
  if (input.localGravityG !== undefined) {
    return Number.isFinite(input.localGravityG) && input.localGravityG >= 0
      ? cleanZero(input.localGravityG)
      : null;
  }
  if (input.localGravityFps2 !== undefined) {
    return Number.isFinite(input.localGravityFps2) && input.localGravityFps2 >= 0
      ? cleanZero(input.localGravityFps2 / STANDARD_GRAVITY_FPS2)
      : null;
  }
  if (input.localGravityMps2 !== undefined) {
    return Number.isFinite(input.localGravityMps2) && input.localGravityMps2 >= 0
      ? cleanZero(input.localGravityMps2 / STANDARD_GRAVITY_MPS2)
      : null;
  }
  return 1;
}

/**
 * Pure CG local-acceleration calculation.
 *
 * Rotates CG specific force `[Nx, Ny, -Nz]` from body FRD into local NED using
 * `[rollRad, pitchRad, yawRad]`, then adds signed local gravity (`-localGravityG`
 * along local Up, `+localGravityG` along local Down) to obtain net vertical
 * acceleration (signed, positive Up) and horizontal acceleration magnitude.
 *
 * Returns `null` if any required input is non-finite or gravity is negative.
 */
export function computeLocalAcceleration(input: CgLocalAccelerationInput): LocalAccelerationSample | null {
  if (
    !Number.isFinite(input.nxG)
    || !Number.isFinite(input.nyG)
    || !Number.isFinite(input.nzG)
    || !Number.isFinite(input.rollRad)
    || !Number.isFinite(input.pitchRad)
    || !Number.isFinite(input.yawRad)
  ) {
    return null;
  }

  const localGravityG = resolveLocalGravityG(input);
  if (localGravityG === null) return null;

  const specificForceFrdG: readonly [number, number, number] = [
    cleanZero(input.nxG),
    cleanZero(input.nyG),
    cleanZero(-input.nzG),
  ];
  const specificForceNedG = rotateFrdToNed(
    specificForceFrdG,
    input.rollRad,
    input.pitchRad,
    input.yawRad,
  );

  // Net Up acceleration = -Down specific force + signed local gravitational acceleration (-localGravityG).
  const signedGravityUpG = -localGravityG;
  const verticalG = cleanZero(-specificForceNedG[2] + signedGravityUpG);
  const netNedG: readonly [number, number, number] = [
    specificForceNedG[0],
    specificForceNedG[1],
    cleanZero(specificForceNedG[2] + localGravityG),
  ];
  const horizontalG = cleanZero(Math.hypot(netNedG[0], netNedG[1]));

  const localGravityMps2 = cleanZero(localGravityG * STANDARD_GRAVITY_MPS2);
  const verticalMps2 = cleanZero(verticalG * STANDARD_GRAVITY_MPS2);
  const horizontalMps2 = cleanZero(horizontalG * STANDARD_GRAVITY_MPS2);
  const netNedMps2: readonly [number, number, number] = [
    cleanZero(netNedG[0] * STANDARD_GRAVITY_MPS2),
    cleanZero(netNedG[1] * STANDARD_GRAVITY_MPS2),
    cleanZero(netNedG[2] * STANDARD_GRAVITY_MPS2),
  ];

  return {
    specificForceFrdG,
    specificForceNedG,
    localGravityG,
    localGravityMps2,
    netNedG,
    netNedMps2,
    verticalG,
    verticalMps2,
    horizontalG,
    horizontalMps2,
    attitudeRad: [cleanZero(input.rollRad), cleanZero(input.pitchRad), cleanZero(input.yawRad)],
  };
}

/**
 * Creates a reusable physics-boundary sampler that reads JSBSim `Nx`, `Ny`,
 * `Nz`, Euler attitude (`phi`, `theta`, `psi`), and `gravity-ft_sec2` together.
 *
 * Missing properties are explicitly probed and reported as
 * `{ available: false, reason: "missing-properties", ... }` — never silently
 * treated as zero. Handles model reloads (batch disposal) automatically.
 */
export function createLocalAccelerationSampler(
  sdk: LocalAccelerationSamplerSdk,
  options: LocalAccelerationSamplerOptions = {},
): LocalAccelerationSampler {
  const allowUnprobedReader = options.allowUnprobedReader === true;
  const buffer = new Float64Array(LOCAL_ACCELERATION_PROPERTIES.length);
  let batch: LocalAccelerationPropertyBatch | null = null;
  let missingProperties: string[] = [];
  let unprobed = false;
  let disposed = false;

  const probeAndBind = (): void => {
    if (batch) {
      try {
        batch.dispose();
      } catch {
        // Batch was already invalidated by a model reload.
      }
      batch = null;
    }
    missingProperties = [];
    unprobed = false;

    const missing = new Set<string>();
    let verified = false;

    if (typeof sdk.createPropertyBatch === "function") {
      try {
        batch = sdk.createPropertyBatch(LOCAL_ACCELERATION_PROPERTIES, { create: false });
        for (const path of batch.missing ?? []) missing.add(path);
        verified = true;
      } catch {
        batch = null;
      }
    }

    if (!verified && typeof sdk.getPropertyCatalog === "function") {
      const catalog = new Set(sdk.getPropertyCatalog().map(parseCatalogPath));
      for (const path of LOCAL_ACCELERATION_PROPERTIES) {
        if (!catalog.has(normalizePropertyPath(path))) missing.add(path);
      }
      verified = true;
    }

    if (!verified && typeof sdk.hasProperty === "function") {
      for (const path of LOCAL_ACCELERATION_PROPERTIES) {
        if (!sdk.hasProperty(path)) missing.add(path);
      }
      verified = true;
    }

    if (!verified) {
      if (!allowUnprobedReader) {
        unprobed = true;
        missingProperties = [...LOCAL_ACCELERATION_PROPERTIES];
      }
      return;
    }

    if (missing.size > 0) {
      if (batch) {
        try {
          batch.dispose();
        } catch {
          // Ignore disposal errors on partial batches.
        }
        batch = null;
      }
      missingProperties = LOCAL_ACCELERATION_PROPERTIES.filter(path => missing.has(path));
    }
  };

  probeAndBind();

  return {
    properties: LOCAL_ACCELERATION_PROPERTIES,
    read(): LocalAccelerationReading {
      if (disposed) {
        throw new Error("This local-acceleration sampler has been disposed.");
      }

      if (unprobed) {
        return unavailableLocalAcceleration("unprobed-reader", missingProperties);
      }
      if (missingProperties.length > 0) {
        return unavailableLocalAcceleration("missing-properties", missingProperties);
      }

      if (batch) {
        try {
          batch.read(buffer);
        } catch {
          // JSBSim invalidates batches when loading a new aircraft model; re-probe once.
          probeAndBind();
          if (unprobed) {
            return unavailableLocalAcceleration("unprobed-reader", missingProperties);
          }
          if (missingProperties.length > 0) {
            return unavailableLocalAcceleration("missing-properties", missingProperties);
          }
          if (batch) {
            (batch as LocalAccelerationPropertyBatch).read(buffer);
          } else {
            for (let i = 0; i < LOCAL_ACCELERATION_PROPERTIES.length; i += 1) {
              buffer[i] = sdk.getPropertyValue(LOCAL_ACCELERATION_PROPERTIES[i]!);
            }
          }
        }
      } else {
        for (let i = 0; i < LOCAL_ACCELERATION_PROPERTIES.length; i += 1) {
          buffer[i] = sdk.getPropertyValue(LOCAL_ACCELERATION_PROPERTIES[i]!);
        }
      }

      const invalidProperties: string[] = [];
      for (let i = 0; i < LOCAL_ACCELERATION_PROPERTIES.length; i += 1) {
        const value = buffer[i]!;
        const isNegativeGravity = i === IDX_GRAVITY_FPS2 && value < 0;
        if (!Number.isFinite(value) || isNegativeGravity) {
          invalidProperties.push(LOCAL_ACCELERATION_PROPERTIES[i]!);
        }
      }
      if (invalidProperties.length > 0) {
        return unavailableLocalAcceleration("non-finite", [], invalidProperties);
      }

      const sample = computeLocalAcceleration({
        nxG: buffer[IDX_NX]!,
        nyG: buffer[IDX_NY]!,
        nzG: buffer[IDX_NZ]!,
        rollRad: buffer[IDX_PHI]!,
        pitchRad: buffer[IDX_THETA]!,
        yawRad: buffer[IDX_PSI]!,
        localGravityFps2: buffer[IDX_GRAVITY_FPS2]!,
      });
      if (!sample) {
        return unavailableLocalAcceleration("non-finite", [], [...LOCAL_ACCELERATION_PROPERTIES]);
      }

      return {
        available: true,
        sample,
      };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (batch) {
        try {
          batch.dispose();
        } catch {
          // Ignore already-disposed batches.
        }
        batch = null;
      }
    },
  };
}

/** One-shot validated CG local-acceleration read at a physics boundary. */
export function readLocalAcceleration(
  sdk: LocalAccelerationSamplerSdk,
  options: LocalAccelerationSamplerOptions = {},
): LocalAccelerationReading {
  const sampler = createLocalAccelerationSampler(sdk, options);
  try {
    return sampler.read();
  } finally {
    sampler.dispose();
  }
}

/**
 * Cross-checks the sampled CG net local acceleration against the finite-difference
 * change in local NED velocity `(nextVelocityNedMps - prevVelocityNedMps) / dtSec`.
 *
 * When both `sampleStart` and `sampleEnd` are provided, compares against their
 * trapezoidal midpoint average so smooth maneuvers match to second order in `dt`,
 * leaving only JSBSim's rotating-earth and curved-earth terms (~<= 0.01 g in
 * atmospheric flight).
 */
export function compareLocalAccelerationToVelocityChange(
  prevVelocityNedMps: readonly [north: number, east: number, down: number],
  nextVelocityNedMps: readonly [north: number, east: number, down: number],
  dtSec: number,
  sampleStart: LocalAccelerationSample,
  sampleEnd: LocalAccelerationSample = sampleStart,
): LocalAccelerationVelocityComparison | null {
  if (
    !Number.isFinite(dtSec) || dtSec <= 0
    || !prevVelocityNedMps.every(Number.isFinite)
    || !nextVelocityNedMps.every(Number.isFinite)
  ) {
    return null;
  }

  const aN = cleanZero((nextVelocityNedMps[0] - prevVelocityNedMps[0]) / dtSec);
  const aE = cleanZero((nextVelocityNedMps[1] - prevVelocityNedMps[1]) / dtSec);
  const aD = cleanZero((nextVelocityNedMps[2] - prevVelocityNedMps[2]) / dtSec);

  const velocityVerticalMps2 = cleanZero(-aD);
  const velocityVerticalG = cleanZero(velocityVerticalMps2 / STANDARD_GRAVITY_MPS2);
  const velocityHorizontalMps2 = cleanZero(Math.hypot(aN, aE));
  const velocityHorizontalG = cleanZero(velocityHorizontalMps2 / STANDARD_GRAVITY_MPS2);

  const sN = cleanZero(0.5 * (sampleStart.netNedMps2[0] + sampleEnd.netNedMps2[0]));
  const sE = cleanZero(0.5 * (sampleStart.netNedMps2[1] + sampleEnd.netNedMps2[1]));
  const sD = cleanZero(0.5 * (sampleStart.netNedMps2[2] + sampleEnd.netNedMps2[2]));

  const sampledVerticalG = cleanZero(-sD / STANDARD_GRAVITY_MPS2);
  const sampledHorizontalG = cleanZero(Math.hypot(sN, sE) / STANDARD_GRAVITY_MPS2);

  const nedDiffMps2: readonly [number, number, number] = [
    cleanZero(sN - aN),
    cleanZero(sE - aE),
    cleanZero(sD - aD),
  ];
  const verticalDiffG = cleanZero(sampledVerticalG - velocityVerticalG);
  const horizontalDiffG = cleanZero(sampledHorizontalG - velocityHorizontalG);

  return {
    dtSec,
    velocityDeltaNedMps2: [aN, aE, aD],
    velocityVerticalMps2,
    velocityVerticalG,
    velocityHorizontalMps2,
    velocityHorizontalG,
    sampledNedMps2: [sN, sE, sD],
    sampledVerticalG,
    sampledHorizontalG,
    nedDiffMps2,
    verticalDiffG,
    horizontalDiffG,
    verticalDiffMps2: cleanZero(verticalDiffG * STANDARD_GRAVITY_MPS2),
    horizontalDiffMps2: cleanZero(horizontalDiffG * STANDARD_GRAVITY_MPS2),
  };
}

/**
 * Builds a vertical-acceleration controller telemetry snapshot from the same
 * accepted-step `LocalAccelerationReading` consumed by the display row.
 */
export function createVerticalAccelerationTelemetry(
  input: VerticalAccelerationTelemetryInput,
): VerticalAccelerationTelemetry {
  const sample = input.reading?.available ? input.reading.sample : null;
  const telemetry: VerticalAccelerationTelemetry = {
    requestedVerticalG: finiteOrNull(input.requestedVerticalG),
    feasibleVerticalG: finiteOrNull(input.feasibleVerticalG),
    measuredVerticalG: sample ? sample.verticalG : null,
    measuredHorizontalG: sample ? sample.horizontalG : null,
    ...(input.minFeasibleVerticalG !== undefined
      ? { minFeasibleVerticalG: finiteOrNull(input.minFeasibleVerticalG) }
      : {}),
    ...(input.maxFeasibleVerticalG !== undefined
      ? { maxFeasibleVerticalG: finiteOrNull(input.maxFeasibleVerticalG) }
      : {}),
    ...(input.pilotG !== undefined ? { pilotG: finiteOrNull(input.pilotG) } : {}),
  };
  return telemetry;
}

function extractVerticalG(
  input: LocalAccelerationReading | LocalAccelerationSample | number | null | undefined,
): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  if ("available" in input) return input.available ? input.sample.verticalG : null;
  return Number.isFinite(input.verticalG) ? input.verticalG : null;
}

function extractHorizontalG(
  input: LocalAccelerationReading | LocalAccelerationSample | number | null | undefined,
): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) && input >= 0 ? input : null;
  if ("available" in input) return input.available ? input.sample.horizontalG : null;
  return Number.isFinite(input.horizontalG) && input.horizontalG >= 0 ? input.horizontalG : null;
}

/**
 * Formats signed vertical acceleration (positive up) in `g`, always displaying
 * an explicit sign (`+0.00 g`, `+1.25 g`, `-0.80 g`) and returning `"—"` when
 * data is missing or non-finite.
 */
export function formatSignedVerticalG(
  input: LocalAccelerationReading | LocalAccelerationSample | number | null | undefined,
  digits = 2,
): string {
  const value = extractVerticalG(input);
  if (value === null) return UNAVAILABLE_ACCELERATION_TEXT;
  const scale = 10 ** digits;
  const rounded = Math.round(value * scale) / scale;
  if (rounded === 0 || Object.is(rounded, -0)) return `+${(0).toFixed(digits)} g`;
  const sign = rounded > 0 ? "+" : "-";
  return `${sign}${Math.abs(rounded).toFixed(digits)} g`;
}

/**
 * Formats unsigned horizontal acceleration magnitude in `g` (`0.00 g`, `1.73 g`)
 * and returning `"—"` when data is missing or invalid.
 */
export function formatHorizontalG(
  input: LocalAccelerationReading | LocalAccelerationSample | number | null | undefined,
  digits = 2,
): string {
  const value = extractHorizontalG(input);
  if (value === null) return UNAVAILABLE_ACCELERATION_TEXT;
  const scale = 10 ** digits;
  const rounded = Math.round(value * scale) / scale;
  return `${(rounded === 0 ? 0 : rounded).toFixed(digits)} g`;
}

/** Projects a `LocalAccelerationReading` into the read-only G-forces tab view model. */
export function buildLocalAccelerationViewModel(
  reading: LocalAccelerationReading | null | undefined,
  digits = 2,
): LocalAccelerationViewModel {
  if (!reading) {
    return {
      available: false,
      verticalText: UNAVAILABLE_ACCELERATION_TEXT,
      horizontalText: UNAVAILABLE_ACCELERATION_TEXT,
      verticalG: null,
      horizontalG: null,
      unavailableReason: "unavailable",
    };
  }
  if (!reading.available) {
    return {
      available: false,
      verticalText: UNAVAILABLE_ACCELERATION_TEXT,
      horizontalText: UNAVAILABLE_ACCELERATION_TEXT,
      verticalG: null,
      horizontalG: null,
      unavailableReason: reading.reason,
    };
  }
  return {
    available: true,
    verticalText: formatSignedVerticalG(reading.sample.verticalG, digits),
    horizontalText: formatHorizontalG(reading.sample.horizontalG, digits),
    verticalG: reading.sample.verticalG,
    horizontalG: reading.sample.horizontalG,
    unavailableReason: null,
  };
}
