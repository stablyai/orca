import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import { markRpcNotSent } from '../rpc/rpc-not-sent'
import type { RpcResponse } from '../rpc/rpc-wire-types'

// 'attempting' covers a synchronous failure inside sendFrame, which may already have queued bytes.
export type RelayWriteState = 'tracked' | 'attempting' | 'written'

type PendingRequest = {
  resolve: (response: RpcResponse) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  written: RelayWriteState
}

export class RelayPendingRequests {
  private readonly pending = new Map<string, PendingRequest>()
  private requestCounter = 0

  nextId(): string {
    return `relay-rpc-${++this.requestCounter}-${Date.now()}`
  }

  track(id: string, request: PendingRequest): void {
    this.pending.set(id, request)
  }

  drop(id: string): void {
    this.pending.delete(id)
  }

  markAttempting(id: string): void {
    const request = this.pending.get(id)
    if (request) {
      request.written = 'attempting'
    }
  }

  markWritten(id: string): void {
    const request = this.pending.get(id)
    if (request) {
      request.written = 'written'
    }
  }

  hasWritten(): boolean {
    return [...this.pending.values()].some((request) => request.written === 'written')
  }

  settle(response: RpcResponse): boolean {
    const request = this.pending.get(response.id)
    if (!request) {
      return false
    }
    clearTimeout(request.timer)
    this.pending.delete(response.id)
    request.resolve(response)
    return true
  }

  rejectAll(error: Error): void {
    if (this.pending.size === 0) {
      return
    }
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      // Fresh errors per entry so the shared failure instance never carries either mark.
      request.reject(
        request.written === 'tracked'
          ? markRpcNotSent(new Error(error.message))
          : markRpcDeliveryUnknown(new Error(error.message))
      )
    }
    this.pending.clear()
  }
}
