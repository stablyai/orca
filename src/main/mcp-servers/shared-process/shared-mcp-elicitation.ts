// Relays an elicitation the child raises while a request waits on it to that request's agent.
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
import type { ChildRequestWatch } from './shared-mcp-child-peer'
import type { AgentSession } from './shared-mcp-session'

type ForwardedRequest = {
  session: AgentSession
  extra: RequestHandlerExtra<Request, Notification>
  /** Aborts when its agent cancels it or its HTTP request ends, unlike `extra.signal` alone. */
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

/** The agents' requests the child may be working on, any of which can be what it asks a person about. */
export class ForwardedRequests {
  private readonly waiting = new Set<ForwardedRequest>()
  /** Cancelled or timed-out ones: a child needn't stop for either, so each counts until answered. */
  private readonly unfinished = new Set<{ sessionId: string | undefined }>()
  /** Orca's own requests the child hasn't answered, which no agent may answer for. */
  private readonly own = new Set<object>()

  trackOwn(send: (watch: ChildRequestWatch) => Promise<Result>): Promise<Result> {
    const mark = {}
    return send({
      sent: () => this.own.add(mark),
      answered: () => this.own.delete(mark),
      unsent: () => this.own.delete(mark)
    })
  }

  async track(
    request: ForwardedRequest,
    send: (watch: ChildRequestWatch) => Promise<Result>
  ): Promise<Result> {
    const mark = { sessionId: request.session.transport.sessionId }
    let owed = false
    this.waiting.add(request)
    try {
      return await send({
        sent: () => {
          owed = true
        },
        answered: () => {
          owed = false
          this.unfinished.delete(mark)
          // Its reply can settle after the child's next message is handled.
          this.waiting.delete(request)
        },
        unsent: () => {
          owed = false
        }
      })
    } catch (error) {
      if (owed) {
        this.unfinished.add(mark)
      }
      throw error
    } finally {
      this.waiting.delete(request)
    }
  }

  /** Sends the child's `elicitation/create` to the one agent whose request can have asked. */
  relayElicitation(
    { method, params }: Request,
    childSignal: AbortSignal,
    timeout: number
  ): Promise<Result> {
    const request = [...this.waiting].at(-1)
    const sessionId = request?.session.transport.sessionId
    // The child can't say which request asks, so another agent's possible one refuses it.
    if (
      !request ||
      this.own.size > 0 ||
      [...this.waiting].some((other) => other.session !== request.session) ||
      [...this.unfinished].some((mark) => mark.sessionId !== sessionId) ||
      !supportsElicitationMode(request.session.capabilities(), params?.mode)
    ) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        'No single agent that supports this elicitation mode is waiting on this server'
      )
    }
    return request.extra.sendRequest({ method, ...(params ? { params } : {}) }, ResultSchema, {
      signal: AbortSignal.any([childSignal, request.signal]),
      timeout
    })
  }
}
