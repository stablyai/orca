import type { IncomingMessage, ServerResponse } from 'node:http'
import type {
  IngestHostPort,
  IngestHostRpcPayload,
  IngestHostRpcRequest
} from './agent-hook-ingest-protocol'

export const CLAUDE_PERMISSION_REQUEST_DECISION = 'claude-permission-request-v1'
export const CLAUDE_PRE_TOOL_USE_DECISION = 'claude-pre-tool-use-v1'
export const AGENT_TOOL_DECISION_HEADER = 'x-orca-hook-decision'
// Match main's 122 s hold budget plus 5 s grace so main's budget timer always wins.
export const PERMISSION_HOLD_TIMEOUT_MS = 127_000
export const INTERACTIVE_RPC_TIMEOUT_MS = 15_000

type PendingRpc = {
  kind: IngestHostRpcRequest['kind']
  decisionHeader?: string
  res: ServerResponse
  timer: ReturnType<typeof setTimeout>
  onClose: () => void
}

export function endHttpResponse(
  res: ServerResponse,
  status: number,
  contentType?: string,
  body?: string
): void {
  if (res.writableEnded || res.destroyed) {
    return
  }
  if (contentType) {
    res.writeHead(status, { 'content-type': contentType })
  } else {
    res.writeHead(status)
  }
  res.end(body)
}

function fallbackReplyForRpc(rpc: PendingRpc): {
  status: number
  contentType?: string
  body?: string
} {
  if (rpc.kind === 'startup-prompt-claim') {
    return { status: 200, contentType: 'application/json', body: '{"allowed":false}' }
  }
  if (rpc.kind === 'hook-decision' && rpc.decisionHeader === CLAUDE_PERMISSION_REQUEST_DECISION) {
    return { status: 200, contentType: 'application/json', body: '{}' }
  }
  return { status: 204 }
}

export class IngestHostRpcChannel {
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()

  constructor(
    private readonly port: IngestHostPort,
    private readonly isStopped: () => boolean
  ) {}

  send(
    req: IncomingMessage,
    res: ServerResponse,
    request: IngestHostRpcPayload,
    timeoutMs: number
  ): void {
    const id = this.nextId++
    req.setTimeout(timeoutMs, () => req.destroy())
    const decisionHeader = request.kind === 'hook-decision' ? request.decisionHeader : undefined
    const onClose = (): void => {
      const rpc = this.pending.get(id)
      if (!rpc) {
        return
      }
      this.pending.delete(id)
      clearTimeout(rpc.timer)
      if (!this.isStopped()) {
        try {
          this.port.postMessage({ type: 'rpc-aborted', id })
        } catch {
          // Port closed during teardown.
        }
      }
    }
    const timer = setTimeout(() => {
      const rpc = this.pending.get(id)
      if (!rpc) {
        return
      }
      const fallback = fallbackReplyForRpc(rpc)
      this.settle(id, fallback.status, fallback.contentType, fallback.body)
      if (!this.isStopped()) {
        try {
          this.port.postMessage({ type: 'rpc-aborted', id })
        } catch {
          // Port closed during teardown.
        }
      }
    }, timeoutMs)
    timer.unref?.()
    this.pending.set(id, { kind: request.kind, decisionHeader, res, timer, onClose })
    res.once('close', onClose)
    try {
      const message: IngestHostRpcRequest = { type: 'rpc-request', id, ...request }
      this.port.postMessage(message)
    } catch {
      const rpc = this.pending.get(id)
      if (rpc) {
        const fallback = fallbackReplyForRpc(rpc)
        this.settle(id, fallback.status, fallback.contentType, fallback.body)
      }
    }
  }

  settle(id: number, status: number, contentType?: string, body?: string): void {
    const rpc = this.pending.get(id)
    if (!rpc) {
      return
    }
    this.pending.delete(id)
    clearTimeout(rpc.timer)
    rpc.res.off('close', rpc.onClose)
    endHttpResponse(rpc.res, status, contentType, body)
  }

  drain(): void {
    for (const [id, rpc] of this.pending) {
      const fallback = fallbackReplyForRpc(rpc)
      this.settle(id, fallback.status, fallback.contentType, fallback.body)
    }
  }
}
