// Keep this error independent of Electron so Node hosts can load the runtime.
export class BrowserError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
  }
}

export function guardedBrowserEvalUnsupported(): BrowserError {
  return new BrowserError(
    'browser_eval_guard_unsupported',
    'The host of this browser page cannot enforce the profile and document guard.',
    { mayHaveStarted: false }
  )
}

export function assertNoUnsupportedEvalGuard(method: string, expectProfileId: unknown): void {
  if (method === 'browserEval' && expectProfileId !== undefined) {
    throw guardedBrowserEvalUnsupported()
  }
}
