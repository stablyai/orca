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
