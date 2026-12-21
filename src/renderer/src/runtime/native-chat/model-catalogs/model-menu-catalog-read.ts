import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '../requests/structured-agent-session-call'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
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
  live: boolean
  claims: Set<{ signal: AbortSignal }>
  completion: Promise<AgentSessionModelCatalogResult>
}
const pending = new Map<string, Request>()

/** Older hosts reject both parameters. A refresh must wait for the listing it starts. */
export async function modelMenuRefreshParams(target: RuntimeClientTarget) {
  return (await structuredAgentSessionHostSupports(
    target,
    AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY
  ))
    ? { relist: true as const, waitForListing: true as const }
    : {}
}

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
    waited
  ])
  let request = pending.get(key)
  if (!request) {
    const record: Request = {
      live: true,
      claims: new Set(),
      completion: Promise.resolve()
        .then(() => {
          const beforeSend = () => {
            if (!record.live || ![...record.claims].some((claim) => !claim.signal.aborted)) {
              throw new Error('Model catalog request withdrawn')
            }
          }
          beforeSend()
          return callStructuredAgentSession<AgentSessionModelCatalogResult>(
            scope.target,
            'agentSession.modelCatalog',
            {
              agent: scope.agent,
              ...(scope.worktree ? { worktree: scope.worktree } : {}),
              ...(scope.selectedModel ? { selectedModel: scope.selectedModel } : {}),
              ...(waited ? { waitForListing: true } : {}),
              ...(scope.relist ? { relist: true } : {})
            },
            { beforeSend }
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
    const stop = subscribeModelMenuInvalidation(scope.target, () => {
      record.live = false
      if (pending.get(key) === record) {
        pending.delete(key)
      }
    })
  }
  const current = request
  const claim = { signal }
  current.claims.add(claim)
  const withdraw = () => {
    current.claims.delete(claim)
    if (!current.claims.size) {
      current.live = false
      if (pending.get(key) === current) {
        pending.delete(key)
      }
    }
  }
  signal.addEventListener('abort', withdraw, { once: true })
  try {
    const answer = await current.completion
    return current.live && !signal.aborted ? answer : undefined
  } catch (error) {
    if (current.live && !signal.aborted) {
      throw error
    }
    return undefined
  } finally {
    signal.removeEventListener('abort', withdraw)
    withdraw()
  }
}
