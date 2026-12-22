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

/** The tool calls waiting on the child, so a request it sends mid-call can reach that call's agent. */
export class WaitingToolCalls {
  private readonly calls = new Set<ToolCall>()
  /** Sessions, ended ones too, with a call the child may still work on though nobody waits. */
  private readonly unfinished = new Set<string | undefined>()

  async track(call: ToolCall, reply: Promise<Result>): Promise<Result> {
    this.calls.add(call)
    try {
      return await reply
    } catch (error) {
      // A child needn't stop for a cancel or a timeout, nor say when it did.
      const timedOut = error instanceof McpError && error.code === ErrorCode.RequestTimeout
      if (call.signal.aborted || timedOut) {
        this.unfinished.add(call.session.transport.sessionId)
      }
      throw error
    } finally {
      this.calls.delete(call)
    }
  }

  /** Sends the child's `elicitation/create` to the agent of the one tool call that can have asked. */
  relayElicitation(
    { method, params }: Request,
    childSignal: AbortSignal,
    timeout: number
  ): Promise<Result> {
    // The child can't say which call asks, so any other agent's call it may be working on refuses it.
    const [call, ...others] = this.calls
    if (
      !call ||
      others.length > 0 ||
      [...this.unfinished].some((id) => id !== call.session.transport.sessionId) ||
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
}
