import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../src/shared/concurrency/abort-signal-reason'
import { sharedPromiseSettlementWaiters } from '../../../../src/shared/concurrency/promise-settlement-waiters'
import { markRpcDeliveryUnknown } from './rpc-delivery-ambiguity'
import { markRpcNotSent } from './rpc-not-sent'
import type { FrameSend } from './rpc-frame-send'
import { openRpcRequestBudget, resolvePostConnectRequestTimeout } from './rpc-request-budget'
import type { SendRequestOptions } from './unvalidated-rpc-request-port'
import type { RpcEnvelopeFields, RpcRequestFrame } from './rpc-envelope-fields'
import type { ConnectionState } from '../connection/connection-state'
import type { RpcResponse } from './rpc-wire-types'

const REQUEST_TIMEOUT_MS = 30_000

type PendingRequest = {
  resolve: (response: RpcResponse) => void
  reject: (error: Error) => void
}

type RequestTrackerOptions = {
  nextId: () => string
  getState: () => ConnectionState
  waitForConnected: (timeoutMs?: number) => Promise<void>
  sendFrame: (frame: RpcRequestFrame) => FrameSend
}

export class RpcClientRequestTracker {
  private readonly pending = new Map<string, PendingRequest>()

  constructor(private readonly options: RequestTrackerOptions) {}

  async sendRequest(
    method: string,
    params?: unknown,
    requestOptions?: SendRequestOptions
  ): Promise<RpcResponse> {
    throwIfSignalAborted(requestOptions?.signal)
    const budget = openRpcRequestBudget(requestOptions)
    const waitStart = budget.startedAt
    const wasConnected = this.options.getState() === 'connected'
    // Both refusals below come before any frame is built, so nothing reached the socket.
    if (requestOptions?.failWhenDisconnected && !wasConnected) {
      throw markRpcNotSent(new Error(`Not connected: ${method}`))
    }
    await waitForPromiseWithSignal(
      this.options.waitForConnected(requestOptions?.timeoutMs),
      requestOptions?.signal
    )
    throwIfSignalAborted(requestOptions?.signal)
    if (requestOptions?.signal && this.options.getState() !== 'connected') {
      throw markRpcNotSent(new Error(`Not connected: ${method}`))
    }
    if (!wasConnected) {
      console.log('[net] sendRequest waited for connect', {
        method,
        waitedMs: Date.now() - waitStart
      })
    }

    requestOptions?.beforeSend?.()
    return this.sendConnectedRequest(
      method,
      params,
      resolvePostConnectRequestTimeout(budget, REQUEST_TIMEOUT_MS),
      requestOptions?.envelope,
      requestOptions?.signal
    )
  }

  sendAuthenticatedRequest(
    method: string,
    params: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS
  ): Promise<RpcResponse> {
    return this.sendConnectedRequest(method, params, timeoutMs)
  }

  private sendConnectedRequest(
    method: string,
    params: unknown,
    timeoutMs: number,
    envelope?: RpcEnvelopeFields,
    signal?: AbortSignal
  ): Promise<RpcResponse> {
    const id = this.options.nextId()
    let timeout: ReturnType<typeof setTimeout>
    const response = new Promise<RpcResponse>((resolve, reject) => {
      timeout = setTimeout(() => {
        this.pending.delete(id)
        console.log('[net] sendRequest TIMEOUT', {
          method,
          timeoutMs,
          state: this.options.getState()
        })
        reject(markRpcDeliveryUnknown(new Error(`Request timed out: ${method}`)))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (response) => {
          clearTimeout(timeout)
          resolve(response)
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        }
      })
      const sent = this.options.sendFrame({ id, method, params, envelope })
      if (sent !== 'sent') {
        this.pending.delete(id)
        clearTimeout(timeout)
        // Settles before a forced close's queued rejectAll; a throw mid-write may have sent bytes.
        const interrupted = new Error('Connection interrupted')
        reject(
          sent === 'not-admitted'
            ? markRpcNotSent(interrupted)
            : markRpcDeliveryUnknown(interrupted)
        )
      }
    })
    return signal
      ? sharedPromiseSettlementWaiters(response).wait({
          signal,
          onAbandon: () => {
            this.pending.delete(id)
            clearTimeout(timeout)
          }
        })
      : response
  }

  resolve(response: RpcResponse): boolean {
    const request = this.pending.get(response.id)
    if (!request) {
      return false
    }
    this.pending.delete(response.id)
    request.resolve(response)
    return true
  }

  rejectAll(reason: string, options?: { deliveryUnknown?: boolean }): void {
    const error = options?.deliveryUnknown
      ? markRpcDeliveryUnknown(new Error(reason))
      : new Error(reason)
    for (const [id, request] of this.pending) {
      this.pending.delete(id)
      queueMicrotask(() => request.reject(error))
    }
  }

  size(): number {
    return this.pending.size
  }
}
