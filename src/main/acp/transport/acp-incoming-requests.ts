import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { errorMessage } from '../../../shared/errors/error-message'
import { AcpRpcError } from './acp-errors'
import type { AcpJsonRpcMessage } from './acp-rpc-envelope'
import type { AcpPeerHandlers } from './acp-json-rpc-peer'

const cancelRequestSchema = lazyZodSchema(() =>
  z.looseObject({ requestId: z.union([z.string(), z.number()]) })
)

type OpenRequest = {
  controller: AbortController
  abandon: () => void
  closed: boolean
  cancelled: boolean
}

export class AcpIncomingRequests {
  private readonly open = new Map<string | number | null, OpenRequest>()

  constructor(
    private readonly handler: AcpPeerHandlers['onRequest'],
    private readonly send: (message: AcpJsonRpcMessage) => Promise<void>,
    private readonly onFailure: (error: Error) => void,
    private readonly capacity: number,
    private readonly diagnose: (message: string) => void
  ) {}

  close(error: Error): void {
    for (const request of this.open.values()) {
      request.closed = true
      request.controller.abort(error)
      request.abandon()
    }
    this.open.clear()
  }

  // Handlers own cancellation replies; do not preempt an answer still being saved.
  cancel(id?: string | number): void {
    for (const [openId, request] of this.open) {
      if ((id === undefined || id === openId) && !request.cancelled) {
        request.cancelled = true
        request.controller.abort(new AcpRpcError(-32800, 'Request cancelled'))
      }
    }
  }

  /** The agent withdrew one request with `$/cancel_request`; its handler still answers it. */
  cancelRequested(params: unknown): void {
    const parsed = cancelRequestSchema.safeParse(params)
    if (parsed.success) {
      this.cancel(parsed.data.requestId)
    }
  }

  handle(id: string | number | null, method: string, params: unknown): void {
    if (this.open.has(id)) {
      this.diagnose('Ignored duplicate ACP incoming request id')
      return
    }
    if (this.open.size >= this.capacity) {
      this.refuse(id, new AcpRpcError(-32603, 'ACP incoming request capacity exceeded'))
      return
    }
    const controller = new AbortController()
    let abandon = (): void => {}
    const abandoned = new Promise<never>((_resolve, reject) => {
      abandon = () => reject(controller.signal.reason)
    })
    const request: OpenRequest = { controller, abandon, closed: false, cancelled: false }
    this.open.set(id, request)
    const retire = (): void => {
      if (this.open.get(id) === request) {
        this.open.delete(id)
      }
    }
    void Promise.race([
      abandoned,
      Promise.resolve().then(() => {
        // Cancellation still reaches the handler so permissions can answer `cancelled`.
        if (request.closed) {
          throw controller.signal.reason
        }
        if (!this.handler) {
          throw new AcpRpcError(-32601, `Unknown ACP client method: ${method}`)
        }
        return this.handler(method, params, { id, signal: controller.signal })
      })
    ])
      .then(async (result) => {
        if (request.closed) {
          return
        }
        // The agent may reuse the id as soon as it reads the response.
        retire()
        await this.sendResult(id, result)
      })
      .catch(async (error) => {
        if (request.closed) {
          return
        }
        retire()
        await this.sendError(
          id,
          request.cancelled
            ? new AcpRpcError(-32800, 'Request cancelled')
            : error instanceof AcpRpcError
              ? error
              : new AcpRpcError(-32603, errorMessage(error))
        )
      })
      .finally(() => {
        retire()
        controller.abort()
      })
  }

  refuse(id: string | number | null, error: AcpRpcError): void {
    void this.sendError(id, error)
  }

  private async sendResult(id: string | number | null, result: unknown): Promise<void> {
    try {
      await this.send({ jsonrpc: '2.0', id, result: result ?? null })
    } catch (failure) {
      this.onFailure(failure instanceof Error ? failure : new Error(String(failure)))
    }
  }

  private async sendError(id: string | number | null, error: AcpRpcError): Promise<void> {
    try {
      await this.send({
        jsonrpc: '2.0',
        id,
        error: { code: error.code, message: error.message, data: error.data }
      })
    } catch (failure) {
      this.onFailure(failure instanceof Error ? failure : new Error(String(failure)))
    }
  }
}
