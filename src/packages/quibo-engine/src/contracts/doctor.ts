import type { Finding, UnclearCaseHook } from './reconciler'
import type { Actor } from './records'

/** How much doctor work the organisation allows: at once, and started per window. */
export type DoctorLimits = { maxConcurrent: number; maxPerWindow: number; windowMinutes: number }

export type DoctorSettingsService = {
  limits: (actor: Actor) => Promise<DoctorLimits>
  setLimits: (actor: Actor, limits: DoctorLimits) => Promise<DoctorLimits>
}

export type Diagnosis = { diagnosis: string; proposal: string }

/** The only way a doctor reaches the engine: the client path, under the doctor actor. */
export type DoctorEngine = (method: string, args: unknown[]) => Promise<unknown>

export type DoctorAgent = {
  diagnose: (finding: Finding, engine: DoctorEngine, signal: AbortSignal) => Promise<Diagnosis>
}

export type Doctor = UnclearCaseHook & {
  /** Closes runs a previous engine process left open. */
  start: () => Promise<void>
  /** Aborts runs in flight and waits for them to be recorded. */
  stop: () => Promise<void>
}
