import type { Finding, UnclearCaseHook } from './reconciler'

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
