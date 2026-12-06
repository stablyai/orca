/** A control request the SDK has no method for, such as Claude Code's `ui_*` surface requests. */
export type ClaudeRawControlRequest = Record<string, unknown> & { subtype: string }

/** Sends one and answers the CLI's `response`. */
export type ClaudeUiRequest = (
  request: ClaudeRawControlRequest,
  options?: { timeoutMs?: number }
) => Promise<unknown>

export type ClaudeUiControls = {
  /** A mod surface request (`ui_attach`, `ui_render`, ...); absent from the SDK's typings. */
  uiRequest?: ClaudeUiRequest
}

type ClaudeControlRun<Query> = <T>(
  subtype: string,
  invoke: (query: Query) => Promise<T>,
  timeoutMs?: number | null
) => Promise<T>

// The SDK query, and a kept agent's, send any control request through `request`, which Query's
// declaration omits; both resolve to the CLI's `{ subtype, response }`.
function sendClaudeRawControlRequest(
  query: unknown,
  request: ClaudeRawControlRequest
): Promise<unknown> {
  const send =
    typeof query === 'object' && query !== null && 'request' in query ? query.request : null
  return typeof send === 'function'
    ? Promise.resolve(send.call(query, request))
    : Promise.reject(new Error(`this SDK exposes no ${request.subtype} request`))
}

function claudeControlAnswer(answer: unknown): unknown {
  return typeof answer === 'object' && answer !== null && 'response' in answer
    ? answer.response
    : undefined
}

/** Runs each request under the control surface's own deadline and error wrapping. */
export function claudeUiRequest<Query>(run: ClaudeControlRun<Query>): ClaudeUiRequest {
  return (request, options) =>
    run(
      request.subtype,
      (query) => sendClaudeRawControlRequest(query, request),
      options?.timeoutMs
    ).then(claudeControlAnswer)
}
