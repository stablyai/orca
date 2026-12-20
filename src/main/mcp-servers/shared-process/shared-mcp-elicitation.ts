// Relays an elicitation the child raises while a tool call waits on it to that call's agent.
import {
  ErrorCode,
  McpError,
  ResultSchema,
  type ClientCapabilities,
  type Notification,
  type Request,
  type Result
} from '@modelcontextprotocol/sdk/types.js'
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { AgentSession } from './shared-mcp-session'

export type ToolCall = {
  session: AgentSession
  extra: RequestHandlerExtra<Request, Notification>
  /** Aborts when the call's agent cancels it or its HTTP request ends, unlike `extra.signal` alone. */
  signal: AbortSignal
}

/**
 * Whether an agent that declared `capabilities` can answer an elicitation of `mode` (form when the
 * request names none). A bare `elicitation: {}` is the legacy declaration of form support only.
 */
function supportsElicitationMode(capabilities: ClientCapabilities | null, mode: unknown): boolean {
  const elicitation = capabilities?.elicitation
  if (!elicitation) {
    return false
  }
  const requested = mode ?? 'form'
  if (requested !== 'form' && requested !== 'url') {
    return false
  }
  if (elicitation.form === undefined && elicitation.url === undefined) {
    return requested === 'form'
  }
  return elicitation[requested] !== undefined
}

/** Sends the child's `elicitation/create` to the agent of the one tool call waiting on it. */
export function relayElicitation(
  calls: ReadonlySet<ToolCall>,
  { method, params }: Request,
  childSignal: AbortSignal,
  timeout: number
): Promise<Result> {
  // The child can't say which call asks, so only a lone waiting call's agent may answer.
  const [call, ...others] = calls
  if (
    !call ||
    others.length > 0 ||
    !supportsElicitationMode(call.session.capabilities(), params?.mode)
  ) {
    throw new McpError(
      ErrorCode.InvalidRequest,
      'No single agent that supports this elicitation mode is waiting on this server'
    )
  }
  return call.extra.sendRequest({ method, ...(params ? { params } : {}) }, ResultSchema, {
    signal: AbortSignal.any([childSignal, call.signal]),
    timeout
  })
}
