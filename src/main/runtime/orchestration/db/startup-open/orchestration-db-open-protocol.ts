export type OrchestrationDbOpenData = {
  path: string
  /** Set to 1 by the thread once its connection is closed, success or not. */
  done: Int32Array
}

export type OrchestrationDbOpenResult = { ok: true; ms: number } | { ok: false; error: string }
