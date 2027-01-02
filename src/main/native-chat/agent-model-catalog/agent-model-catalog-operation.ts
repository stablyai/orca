import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type {
  AgentModelCatalogReadParams,
  AgentModelCatalogServiceDeps
} from './agent-model-catalog-service-contract'
import { agentModelCatalogRequestKey } from './agent-model-catalog-snapshot'
import {
  AGENT_MODEL_CATALOG_PICKER_WAIT_MS,
  runAgentModelCatalogOperation
} from './agent-model-catalog-listing-waiters'

export type AgentModelCatalogReadOperation = {
  deadline?: number
  retirement: number
  signal: AbortSignal
  current: (options?: { ignoreDeadline: true }) => boolean
  controller: AbortController
}

/** Capture the original invocation before the caller awaits its receiving owner. */
export function captureAgentModelCatalogRead(
  deps: AgentModelCatalogServiceDeps,
  lifetime: AbortSignal,
  params: AgentModelCatalogReadParams
): AgentModelCatalogReadOperation {
  const deadline =
    params.deadline ??
    (!params.savedOnly ? Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS : undefined)
  const retirement = deps.store.retirementRevision(params.agent)
  const original = { ...params, records: undefined, operation: undefined }
  const identity = agentModelCatalogRequestKey(deps, original)
  const controller = new AbortController()
  const signal = AbortSignal.any(
    params.signal ? [lifetime, controller.signal, params.signal] : [lifetime, controller.signal]
  )
  return {
    deadline,
    retirement,
    signal,
    controller,
    current: (options) =>
      !signal.aborted &&
      (options?.ignoreDeadline || deadline === undefined || Date.now() < deadline) &&
      deps.store.retirementRevision(params.agent) === retirement &&
      agentModelCatalogRequestKey(deps, original) === identity
  }
}

/** Only a new request can safely reacquire the selected account and workspace. */
export function interruptedAgentModelCatalogRead(
  operation: AgentModelCatalogReadOperation,
  invalidated?: AbortSignal,
  deadline = operation.deadline
) {
  if (
    operation.signal.aborted ||
    (!invalidated?.aborted && operation.current({ ignoreDeadline: true }))
  ) {
    return
  }
  return {
    origin: 'unknown' as const,
    listingInProgress: true as const,
    ...(deadline !== undefined && Date.now() >= deadline ? { waitExpired: true as const } : {})
  }
}

/** Reuse the existing bounded operation while the host, rather than the core, acquires scope. */
export async function withinAgentModelCatalogRead<T>(
  operation: AgentModelCatalogReadOperation,
  read: () => Promise<T>
): Promise<T | undefined> {
  if (!operation.current()) {
    return undefined
  }
  let result: { value: T } | { error: unknown } | undefined
  const run = async () => {
    try {
      const value = await read()
      if (operation.current()) {
        result = { value }
      }
    } catch (error) {
      if (operation.current()) {
        result = { error }
      }
    }
  }
  if (operation.deadline === undefined) {
    await waitForPromiseWithSignal(run(), operation.signal).catch(() => undefined)
  } else if (operation.current()) {
    const waitController = new AbortController()
    const abortWait = (): void => waitController.abort(operation.signal.reason)
    if (operation.signal.aborted) {
      abortWait()
    } else {
      operation.signal.addEventListener('abort', abortWait, { once: true })
    }
    try {
      await runAgentModelCatalogOperation(
        run,
        operation.deadline - Date.now(),
        waitController,
        () => {}
      )
    } finally {
      operation.signal.removeEventListener('abort', abortWait)
    }
  }
  if (!operation.current() || !result) {
    return undefined
  }
  if ('error' in result) {
    throw result.error
  }
  return result.value
}
