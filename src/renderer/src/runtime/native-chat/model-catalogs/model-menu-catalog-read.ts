import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '../requests/structured-agent-session-call'
import { hostModelCatalogAgentGeneration } from './host-model-catalog-snapshots'
import { modelMenuRequestContext, subscribeModelMenuInvalidation } from './model-menu-invalidation'

export type ModelMenuReadScope = {
  target: RuntimeClientTarget
  agent: string
  worktree?: string
  selectedModel?: string
  /** Ask the host to re-list past any cached TTL; only set when the host supports relist. */
  relist?: boolean
}
type Request = {
  controller: AbortController
  claims: Set<{ signal: AbortSignal }>
  completion: Promise<AgentSessionModelCatalogResult>
}
const pending = new Map<string, Request>()

/** Shares only identical outstanding transport, never completed rows or opposite phases. */
export async function readModelMenuCatalog(
  scope: ModelMenuReadScope,
  waited: boolean,
  signal: AbortSignal
) {
  if (signal.aborted) {
    return undefined
  }
  const key = JSON.stringify([
    scope.target,
    scope.agent,
    scope.worktree,
    scope.selectedModel,
    scope.relist === true,
    modelMenuRequestContext(scope.target),
    hostModelCatalogAgentGeneration(scope.target, scope.agent),
    waited
  ])
  const retire = (record: Request): void => {
    if (pending.get(key) === record) {
      pending.delete(key)
    }
    record.controller.abort()
  }
  let request = pending.get(key)
  if (!request) {
    const controller = new AbortController()
    const record: Request = {
      controller,
      claims: new Set(),
      completion: Promise.resolve()
        .then(() => {
          const beforeSend = () => {
            if (controller.signal.aborted || record.claims.size === 0) {
              throw new Error('Model catalog request withdrawn')
            }
          }
          beforeSend()
          return callStructuredAgentSession(
            scope.target,
            'agentSession.modelCatalog',
            {
              agent: scope.agent,
              ...(scope.worktree ? { worktree: scope.worktree } : {}),
              ...(scope.selectedModel ? { selectedModel: scope.selectedModel } : {}),
              ...(waited ? { waitForListing: true } : {}),
              ...(scope.relist ? { relist: true } : {})
            },
            {
              beforeSend,
              ...(scope.target.kind === 'environment' ? { signal: controller.signal } : {})
            }
          )
        })
        .finally(() => {
          stop()
          if (pending.get(key) === record) {
            pending.delete(key)
          }
        })
    }
    request = record
    pending.set(key, record)
    const stop = subscribeModelMenuInvalidation(scope.target, () => retire(record))
  }
  const current = request
  const claim = { signal }
  current.claims.add(claim)
  const withdraw = () => {
    current.claims.delete(claim)
    if (!current.claims.size && pending.get(key) === current) {
      retire(current)
    }
  }
  signal.addEventListener('abort', withdraw, { once: true })
  try {
    const answer = await current.completion
    return !current.controller.signal.aborted && !signal.aborted ? answer : undefined
  } catch (error) {
    if (!current.controller.signal.aborted && !signal.aborted) {
      throw error
    }
    return undefined
  } finally {
    signal.removeEventListener('abort', withdraw)
    withdraw()
  }
}
