import type { IncomingMessage, ServerResponse } from 'node:http'
import type { IngestHostRpcRequest } from './agent-hook-ingest-host-protocol'

type PendingRpc = {
  res: ServerResponse
  fallbackStatus: number
  fallbackBody?: string
  timer: ReturnType<typeof setTimeout>
  onClose: () => void
}

export function sendIngestHttpResponse(
  res: ServerResponse,
  status: number,
  body?: string,
  contentType?: string
): void {
  if (res.writableEnded || res.destroyed) {
    return
  }
  if (body !== undefined) {
    res.writeHead(status, { 'content-type': contentType ?? 'application/json' })
    res.end(body)
    return
  }
  res.writeHead(status)
  res.end()
}

export class IngestPendingRpcTable {
  private nextId = 0
  private readonly pending = new Map<number, PendingRpc>()

  constructor(
    private readonly postRpc: (request: IngestHostRpcRequest) => void,
    private readonly postCancel: (id: number) => void
  ) {}

  dispatch(
    req: IncomingMessage,
    res: ServerResponse,
    request: Omit<IngestHostRpcRequest, 'type' | 'id'>,
    timeoutMs: number,
    fallbackStatus: number,
    fallbackBody?: string
  ): void {
    const id = ++this.nextId
    req.setTimeout(timeoutMs, () => req.destroy())
    res.socket?.setTimeout(0)
    const onClose = (): void => {
      const current = this.pending.get(id)
      if (!current) {
        return
      }
      this.pending.delete(id)
      clearTimeout(current.timer)
      this.postCancel(id)
    }
    const timer = setTimeout(() => {
      this.settle(id, fallbackStatus, fallbackBody)
      this.postCancel(id)
    }, timeoutMs)
    timer.unref?.()
    this.pending.set(id, { res, fallbackStatus, fallbackBody, timer, onClose })
    res.once('close', onClose)
    this.postRpc({ ...request, type: 'rpc', id } as IngestHostRpcRequest)
  }

  settle(id: number, status: number, body?: string, contentType?: string): void {
    const current = this.pending.get(id)
    if (!current) {
      return
    }
    this.pending.delete(id)
    clearTimeout(current.timer)
    current.res.off('close', current.onClose)
    sendIngestHttpResponse(current.res, status, body, contentType)
  }

  drainAll(): void {
    for (const [id, current] of [...this.pending.entries()]) {
      this.settle(id, current.fallbackStatus, current.fallbackBody)
    }
  }
}
