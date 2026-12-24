import { RuntimeConnectionChangedBeforeSendError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isOrchestrationMutation } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { WebRuntimePendingRequest } from './web-runtime-connection-frame-router'

const REQUEST_TIMEOUT_MS = 30_000

type WebRuntimeRequestRegistryOptions = {
  deviceToken: string
  nextId: () => string
  waitForConnected: (timeoutMs?: number, signal?: AbortSignal) => Promise<void>
  sendEncrypted: (message: unknown) => boolean
}

export const RUNTIME_CONNECTION_CHANGED_MESSAGE = 'Runtime connection changed; try again.'

export class WebRuntimeRequestRegistry {
  readonly pending = new Map<string, WebRuntimePendingRequest>()
  /** Bumped per established connection, so a caller can pin a request to the one it probed. */
  connectionEpoch = 0

  constructor(private readonly options: WebRuntimeRequestRegistryOptions) {}

  /** Sends now, without waiting for 'connected': the device-key migration socket. */
  callNow(method: string, params?: unknown): Promise<RuntimeRpcResponse<unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.options.nextId()
      const timeout = window.setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Request timed out: ${method}`))
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, { method, resolve, reject, timeout })
      if (
        !this.options.sendEncrypted({ id, deviceToken: this.options.deviceToken, method, params })
      ) {
        this.pending.delete(id)
        window.clearTimeout(timeout)
        reject(new Error('Remote Orca runtime is not connected.'))
      }
    })
  }

  connectionOpened(): void {
    this.connectionEpoch += 1
  }

  async call(
    method: string,
    params?: unknown,
    callOptions?: {
      timeoutMs?: number
      /** Reply budget once connected; timeoutMs still bounds waitForConnected. */
      responseTimeoutMs?: number
      signal?: AbortSignal
      expectedConnectionEpoch?: number
      executionHost?: string
      idlePassive?: boolean
      beforeSend?: () => void
      onDispatched?: () => void
    }
  ): Promise<RuntimeRpcResponse<unknown>> {
    const signal = callOptions?.signal
    await this.options.waitForConnected(callOptions?.timeoutMs, signal)
    signal?.throwIfAborted()
    // Why: checked once the connection is ready, right before sending — where a silent reconnect lands.
    if (
      callOptions?.expectedConnectionEpoch !== undefined &&
      callOptions.expectedConnectionEpoch !== this.connectionEpoch
    ) {
      throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
    }
    callOptions?.beforeSend?.()
    return new Promise((resolve, reject) => {
      const id = this.options.nextId()
      const timeoutMs =
        callOptions?.responseTimeoutMs ?? callOptions?.timeoutMs ?? REQUEST_TIMEOUT_MS
      const timeout = window.setTimeout(() => {
        this.pending.delete(id)
        cleanup()
        reject(new Error(`Request timed out: ${method}`))
      }, timeoutMs)
      const cleanup = (): void => {
        signal?.removeEventListener('abort', abort)
      }
      const abort = (): void => {
        this.pending.delete(id)
        window.clearTimeout(timeout)
        cleanup()
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', abort, { once: true })
      this.pending.set(id, {
        method,
        resolve: (value) => {
          cleanup()
          resolve(value)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
        timeout
      })
      const orchestrationEnvelope = isOrchestrationMutation(method, params)
        ? { orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION }
        : undefined
      if (
        !this.options.sendEncrypted({
          id,
          deviceToken: this.options.deviceToken,
          method,
          params,
          ...(callOptions?.executionHost ? { executionHost: callOptions.executionHost } : {}),
          ...(callOptions?.idlePassive ? { idlePassive: true } : {}),
          ...orchestrationEnvelope
        })
      ) {
        this.pending.delete(id)
        window.clearTimeout(timeout)
        cleanup()
        reject(new Error('Remote Orca runtime is not connected.'))
        return
      }
      callOptions?.onDispatched?.()
    })
  }

  rejectAll(reason: string | Error): void {
    const error = typeof reason === 'string' ? new Error(reason) : reason
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      window.clearTimeout(pending.timeout)
      pending.reject(error)
    }
  }
}
