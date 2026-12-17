import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

// The host sends these passthrough refusals as their bare wire code; each entry names the subject.
const RUNTIME_REFUSAL_EXPLANATIONS: ReadonlyMap<string, (subject: string) => string> = new Map([
  [
    'terminal_tab_pinned',
    (terminal: string) =>
      `Terminal ${terminal} is in a pinned tab, so Orca did not close it. Unpin the tab in Orca first.`
  ],
  ['selector_not_found', (subject: string) => `Orca has no open tab for ${subject}.`],
  [
    'tab_pinned',
    (tab: string) =>
      `The tab of ${tab} is pinned, and pinned tabs stay out of tab groups. Unpin the tab in Orca first.`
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
