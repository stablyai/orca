import { markRpcDeliveryUnknown } from '../rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../rpc/rpc-wire-types'

type PendingRequest = {
  resolve: (response: RpcResponse) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  written: boolean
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

  markWritten(id: string): void {
    const request = this.pending.get(id)
    if (request) {
      request.written = true
    }
  }

  hasWritten(): boolean {
    return [...this.pending.values()].some((request) => request.written)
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
      const unknown = markRpcDeliveryUnknown(new Error(error.message))
      if (request.written) {
        request.reject(unknown)
      } else {
        // A synchronous close can precede the send verdict. Let a definite refusal reject first.
        queueMicrotask(() => request.reject(unknown))
      }
    }
    this.pending.clear()
  }
}
