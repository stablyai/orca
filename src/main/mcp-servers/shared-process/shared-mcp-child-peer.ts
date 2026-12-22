// Orca's end of a shared server: it sends agents' requests on as its own, and reports which of them the
// child still owes an answer, since the SDK forgets a request once it's cancelled or timed out.
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  ResultSchema,
  type JSONRPCRequest,
  type Notification,
  type Request,
  type Result
} from '@modelcontextprotocol/sdk/types.js'
import { McpPeer } from './shared-mcp-peer'

export type ChildRequestWatch = {
  sent: () => unknown
  /** The child answered, even long after Orca stopped waiting. */
  answered: () => unknown
}

export class SharedMcpChildPeer extends McpPeer {
  /** Whose request `request()` is writing; it reaches the transport before that call returns. */
  private sending: ChildRequestWatch | null = null
  private readonly owed = new Map<string, ChildRequestWatch>()

  override async connect(transport: Transport): Promise<void> {
    const send = transport.send.bind(transport)
    transport.send = (message, options) => {
      if (this.sending && 'method' in message && 'id' in message) {
        this.sending.sent()
        this.owed.set(String(message.id), this.sending)
      }
      return send(message, options)
    }
    // The SDK keeps this and calls it ahead of its own handling.
    transport.onmessage = (message) => {
      if (!('method' in message) && 'id' in message) {
        const id = String(message.id)
        this.owed.get(id)?.answered()
        this.owed.delete(id)
      }
    }
    await super.connect(transport)
  }

  /** A request of Orca's own, which the child may ask about as it may an agent's. */
  ask(request: Request, watch: ChildRequestWatch): Promise<Result> {
    this.sending = watch
    const reply = this.request(request, ResultSchema)
    this.sending = null
    return reply
  }

  /** An agent's request, sent on as this peer's own; its progress and cancel go along. */
  passOn(
    { method, params }: JSONRPCRequest,
    extra: RequestHandlerExtra<Request, Notification>,
    signal: AbortSignal | undefined,
    timeout: number,
    watch: ChildRequestWatch
  ): Promise<Result> {
    const token = params?._meta?.progressToken
    this.sending = watch
    const reply = this.request({ method, ...(params ? { params } : {}) }, ResultSchema, {
      ...(signal ? { signal } : {}),
      timeout,
      resetTimeoutOnProgress: true,
      ...(token === undefined
        ? {}
        : {
            onprogress: (progress) =>
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: { ...progress, progressToken: token }
                })
                .catch(() => {})
          })
    })
    this.sending = null
    return reply
  }
}
