import { withRemoteRuntimeConnectionHint } from '../../../../../shared/remote-runtime/remote-runtime-connection-hint'
import { createWebRuntimeTransportError } from './web-runtime-client-error'
import type { WebRuntimeConnectionState } from './web-runtime-connection-frame-router'

type WebRuntimeConnectionWaiterOptions = {
  endpoint: string
  getState: () => WebRuntimeConnectionState
  getAuthError: () => Error
  isIntentionallyClosed: () => boolean
}

export class WebRuntimeConnectionWaiters {
  private readonly waiters: { resolve: () => void; reject: (error: unknown) => void }[] = []

  constructor(private readonly options: WebRuntimeConnectionWaiterOptions) {}

  wait(timeoutMs = 30_000, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    if (this.options.getState() === 'connected') {
      return Promise.resolve()
    }
    if (this.options.getState() === 'auth-failed') {
      return Promise.reject(this.options.getAuthError())
    }
    if (this.options.isIntentionallyClosed()) {
      return Promise.reject(new Error('Remote Orca runtime connection closed.'))
    }
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        window.clearTimeout(timeout)
        signal?.removeEventListener('abort', abort)
        const index = this.waiters.indexOf(waiter)
        if (index !== -1) {
          this.waiters.splice(index, 1)
        }
      }
      const abort = (): void => {
        cleanup()
        reject(signal?.reason)
      }
      const timeout = window.setTimeout(() => {
        cleanup()
        reject(
          createWebRuntimeTransportError(
            'remote_runtime_unavailable',
            withRemoteRuntimeConnectionHint(
              'Timed out while connecting to the remote Orca runtime.',
              this.options.endpoint
            ),
            { requestSent: false }
          )
        )
      }, timeoutMs)
      const waiter = {
        resolve: () => {
          cleanup()
          resolve()
        },
        reject: (error: unknown) => {
          cleanup()
          reject(error)
        }
      }
      this.waiters.push(waiter)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  resolveAll(): void {
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve()
    }
  }

  rejectUnavailable(): void {
    this.rejectAll(
      new Error(
        withRemoteRuntimeConnectionHint(
          'Could not connect to the remote Orca runtime.',
          this.options.endpoint
        )
      )
    )
  }

  rejectAll(error: unknown): void {
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(error)
    }
  }
}
