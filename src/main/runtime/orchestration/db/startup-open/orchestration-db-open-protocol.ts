/** One open per launch: whoever moves the state off NOT_STARTED runs it. */
export const OPEN_STATE = {
  NOT_STARTED: 0,
  THREAD_OPENING: 1,
  THREAD_DONE: 2,
  MAIN_CLAIMED: 3,
  THREAD_FAILED: 4
} as const

export type OrchestrationDbOpenData = {
  path: string
  /** One Int32 holding an OPEN_STATE value, shared with main. */
  state: Int32Array
}

export type OrchestrationDbOpenResult =
  | { ok: true; ms: number }
  | { ok: false; error: string }
  | { ok: false; skipped: true }
