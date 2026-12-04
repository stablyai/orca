import {
  abortSignalReason,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'

export async function callDesktopModelCatalog(params: unknown, signal: AbortSignal) {
  signal.throwIfAborted()
  const id = createNonSecureContextUuid()
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS + 1_000)
  const cancelled = Promise.withResolvers<never>()
  let cancelling = false
  const cancel = () => {
    if (cancelling) {
      return
    }
    cancelling = true
    void window.api.runtime.cancelModelCatalogRead(id).then(
      () => cancelled.reject(abortSignalReason(signal)),
      () => undefined
    )
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    // Hold the slot until main answers the cancellation or the reply deadline expires.
    return await waitForPromiseWithSignal(
      Promise.race([
        window.api.runtime.call({
          method: 'agentSession.modelCatalog',
          params,
          modelCatalogReadId: id
        }),
        cancelled.promise
      ]),
      deadline.signal
    )
  } catch (error) {
    if (deadline.signal.aborted) {
      cancel()
      throw new Error('Model catalog request timed out')
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}
