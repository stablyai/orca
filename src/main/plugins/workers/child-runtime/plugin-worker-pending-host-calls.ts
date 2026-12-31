import {
  pluginCancel,
  pluginFailure,
  pluginRequest,
  type PluginEnvelope,
  type PluginError,
  type PluginResponse
} from '#shared/plugins/frames/plugin-protocol'
import { CANCELLED_PLUGIN_ERROR, createHostCallError } from './plugin-host-call-errors'

export type PluginWorkerPendingHostCalls = {
  call(method: string, params: unknown, signal: AbortSignal | undefined): Promise<unknown>
  settle(response: PluginResponse): void
  failAll(error: PluginError): void
}

/** The worker's `orca.*` calls that are waiting for the parent to answer. */
export function createPluginWorkerPendingHostCalls(
  send: (message: PluginEnvelope) => void
): PluginWorkerPendingHostCalls {
  const pending = new Map<number, (response: PluginResponse) => void>()
  let nextId = 0

  function settle(response: PluginResponse): void {
    const resolveCall = pending.get(response.id)
    pending.delete(response.id)
    resolveCall?.(response)
  }

  return {
    settle,
    call(method, params, signal) {
      if (signal?.aborted) {
        return Promise.reject(createHostCallError(CANCELLED_PLUGIN_ERROR))
      }
      const id = nextId++
      return new Promise<unknown>((resolve, reject) => {
        const abort = (): void => {
          pending.delete(id)
          send(pluginCancel(id))
          reject(createHostCallError(CANCELLED_PLUGIN_ERROR))
        }
        signal?.addEventListener('abort', abort, { once: true })
        pending.set(id, (response) => {
          signal?.removeEventListener('abort', abort)
          if (response.error) {
            reject(createHostCallError(response.error))
          } else {
            resolve(response.result)
          }
        })
        try {
          send(pluginRequest(id, method, params))
        } catch (error) {
          // Something in `params` cannot be sent, so no answer will ever come.
          pending.delete(id)
          signal?.removeEventListener('abort', abort)
          reject(error)
        }
      })
    },
    failAll(error) {
      for (const id of pending.keys()) {
        settle(pluginFailure(id, error))
      }
    }
  }
}
