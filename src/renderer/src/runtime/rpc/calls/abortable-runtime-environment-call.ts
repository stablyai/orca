import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export function createRuntimeRpcAbortError(): Error {
  const error = new Error('Runtime request aborted')
  error.name = 'AbortError'
  return error
}

export class RuntimeRpcDeadlineError extends Error {
  constructor(method: string) {
    super(`Runtime request timed out before ${method} completed`)
    this.name = 'RuntimeRpcDeadlineError'
  }
}

export async function callAbortableRuntimeEnvironment(
  environmentId: string,
  method: string,
  params: unknown,
  timeoutMs: number | undefined,
  signal: AbortSignal,
  expectedEnvironmentPairingRevision?: number,
  expectedEnvironmentRuntimeId?: string,
  background?: boolean,
  wake?: boolean,
  responseTimeoutMs?: number,
  personAsked?: boolean
): Promise<RuntimeRpcResponse<unknown>> {
  if (signal.aborted) {
    throw createRuntimeRpcAbortError()
  }
  // Unsubscribe closes the host request context; one-shot calls cannot cancel host work.
  return new Promise((resolve, reject) => {
    const subscriptionId = createBrowserUuid()
    let handle: { unsubscribe: () => void } | null = null
    let settled = false
    // Subscription timeout bounds start only; retain the response deadline or connected unresponsive hosts stall forever.
    const deadlineMs = responseTimeoutMs ?? timeoutMs
    const deadline =
      deadlineMs === undefined
        ? null
        : setTimeout(() => {
            finish(() => reject(new RuntimeRpcDeadlineError(method)))
          }, deadlineMs)
    const finish = (complete: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      if (deadline !== null) {
        clearTimeout(deadline)
      }
      signal.removeEventListener('abort', onAbort)
      handle?.unsubscribe()
      if (!handle) {
        void window.api.runtimeEnvironments
          .cancelSubscription({ subscriptionId })
          .catch(() => undefined)
      }
      complete()
    }
    const onAbort = (): void => finish(() => reject(createRuntimeRpcAbortError()))
    signal.addEventListener('abort', onAbort, { once: true })
    void window.api.runtimeEnvironments
      .subscribe(
        {
          subscriptionId,
          selector: environmentId,
          method,
          params,
          timeoutMs,
          expectedEnvironmentPairingRevision,
          expectedEnvironmentRuntimeId,
          ...(background ? { background: true } : {}),
          ...(wake ? { wake: true } : {}),
          ...(personAsked ? { personAsked: true } : {})
        },
        {
          onResponse: (response) => finish(() => resolve(response)),
          onError: (error) => finish(() => reject(new Error(error.message))),
          onClose: () =>
            finish(() => reject(new Error(`Runtime request closed before ${method} completed`)))
        }
      )
      .then((subscription) => {
        handle = subscription
        if (settled) {
          subscription.unsubscribe()
        }
      })
      .catch((error) => finish(() => reject(error)))
  })
}
