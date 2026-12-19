import { claudeQueryControlRequester, type RunControl } from './claude-agent-sdk-mcp-app-controls'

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
  /** Takes the agent's own `ui_*` asks (`ui_copy`, `ui_prompt_fill`, ...); false when this
   *  connection can't, so the surface must not offer to answer them. */
  answerUiAsks?: (answerer: ClaudeUiAnswerer) => boolean
}

export type ClaudeUiAnswerer = (
  subtype: string,
  request: Record<string, unknown>,
  signal: AbortSignal
) => Promise<Record<string, unknown>>

/** The SDK's hook for a host that answers those asks; absent from its typings. */
export type ClaudeUiHost = Record<
  'copy' | 'promptFill' | 'promptRead',
  (request: Record<string, unknown>, options: { signal: AbortSignal }) => Promise<unknown>
>

export function claudeUiAnswering(query: object): NonNullable<ClaudeUiControls['answerUiAsks']> {
  return (answerer) => {
    const setUiHost = 'setUiHost' in query ? query.setUiHost : null
    if (typeof setUiHost !== 'function') {
      return false
    }
    const host: ClaudeUiHost = {
      copy: (request, { signal }) => answerer('ui_copy', request, signal),
      promptFill: (request, { signal }) => answerer('ui_prompt_fill', request, signal),
      promptRead: (request, { signal }) => answerer('ui_prompt_read', request, signal)
    }
    setUiHost.call(query, host)
    return true
  }
}

/** Runs each request under the control surface's own deadline and error wrapping. */
export function claudeUiRequest(
  run: RunControl,
  missing: (subtype: string) => Promise<never>
): ClaudeUiRequest {
  return (request, options) =>
    run(
      request.subtype,
      (query) => {
        const send = claudeQueryControlRequester(query)
        return send ? send(request) : missing(request.subtype)
      },
      options?.timeoutMs
    )
}
