import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

// The host sends these passthrough refusals as their bare wire code; each entry names the subject.
const RUNTIME_REFUSAL_EXPLANATIONS: ReadonlyMap<string, (subject: string) => string> = new Map([
  [
    'terminal_tab_pinned',
    (terminal: string) =>
      `Terminal ${terminal} is in a pinned tab, so Quibo did not close it. Unpin the tab in Quibo first.`
  ]
])

/** Replaces a bare runtime refusal code with readable copy; the code and data are unchanged. */
export function explainRuntimeRefusal(error: unknown, subject: string): unknown {
  if (!(error instanceof RuntimeClientError) || error.message !== error.code) {
    return error
  }
  const explain = RUNTIME_REFUSAL_EXPLANATIONS.get(error.code)
  if (!explain) {
    return error
  }
  // Keep the host envelope so --json still reports the request id and runtime id.
  if (error instanceof RuntimeRpcFailureError) {
    return new RuntimeRpcFailureError({
      ...error.response,
      error: { ...error.response.error, message: explain(subject) }
    })
  }
  return new RuntimeClientError(error.code, explain(subject), error.data)
}
