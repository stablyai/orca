import type { StoreApi } from 'zustand'
import { isCompleteAgentInventoryKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import type { LocalAgentInventoryLifecycle } from './local-agent-inventory-refresh'
import { createEmptyLocalDetectedAgentState } from './local-detected-agent-store-state'
import type { AppState } from '../../types'

/** A dropped inventory's in-flight probes and failure flags predate the disabled list. */
function forgetEnabledContexts(keyed: Map<string, unknown> | Set<string>): void {
  for (const contextKey of keyed.keys()) {
    if (!isCompleteAgentInventoryKey(contextKey)) {
      keyed.delete(contextKey)
    }
  }
}

function keepCompleteInventories<T>(byContext: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(byContext).filter(([contextKey]) => isCompleteAgentInventoryKey(contextKey))
  )
}

export function clearLocalAgentLifecycle(lifecycle: LocalAgentInventoryLifecycle): void {
  lifecycle.localDetectionGeneration += 1
  lifecycle.detectPromises.clear()
  lifecycle.refreshPromises.clear()
  lifecycle.staleRefreshPromises.clear()
  lifecycle.completeScanPromises.clear()
  lifecycle.lastFreshAtByContext.clear()
  lifecycle.contextProbeSeq.clear()
  lifecycle.hostScopeByContextKey.clear()
  lifecycle.failedDetectContextKeys.clear()
  lifecycle.refusedContextKeys.clear()
  lifecycle.stoppedContextKeys.clear()
  lifecycle.detectedContextKey = null
  lifecycle.legacyDetectContextKey = null
  lifecycle.legacyRefreshContextKey = null
}

export function deleteLocalAgentLifecycleContexts(
  lifecycle: LocalAgentInventoryLifecycle,
  contextKeys: Iterable<string>
): void {
  const removedScopes = new Set<string>()
  for (const contextKey of contextKeys) {
    lifecycle.detectPromises.delete(contextKey)
    lifecycle.refreshPromises.delete(contextKey)
    lifecycle.completeScanPromises.delete(contextKey)
    lifecycle.lastFreshAtByContext.delete(contextKey)
    lifecycle.contextProbeSeq.delete(contextKey)
    const scope = lifecycle.hostScopeByContextKey.get(contextKey)
    if (scope !== undefined) {
      removedScopes.add(scope)
      lifecycle.hostScopeByContextKey.delete(contextKey)
    }
    lifecycle.failedDetectContextKeys.delete(contextKey)
    lifecycle.refusedContextKeys.delete(contextKey)
    lifecycle.stoppedContextKeys.delete(contextKey)
  }
  if (removedScopes.size > 0) {
    const remainingScopes = new Set(lifecycle.hostScopeByContextKey.values())
    const evictedPromises = new Set<Promise<void>>()
    for (const scope of removedScopes) {
      if (!remainingScopes.has(scope)) {
        const pending = lifecycle.staleRefreshPromises.get(scope)
        if (pending !== undefined && isCompleteAgentInventoryKey(scope)) {
          evictedPromises.add(pending)
        }
        lifecycle.staleRefreshPromises.delete(scope)
      }
    }
    for (const [scope, pending] of lifecycle.staleRefreshPromises) {
      if (evictedPromises.has(pending)) {
        lifecycle.staleRefreshPromises.delete(scope)
      }
    }
  }
}

/** A changed disabled list only re-filters the enabled inventories; the complete one does not depend on it. */
export function dropEnabledLocalAgentInventories(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  lifecycle: LocalAgentInventoryLifecycle
): void {
  const state = get()
  lifecycle.detectedContextKey = null
  lifecycle.legacyDetectContextKey = null
  lifecycle.legacyRefreshContextKey = null
  forgetEnabledContexts(lifecycle.detectPromises)
  forgetEnabledContexts(lifecycle.refreshPromises)
  forgetEnabledContexts(lifecycle.staleRefreshPromises)
  forgetEnabledContexts(lifecycle.completeScanPromises)
  forgetEnabledContexts(lifecycle.lastFreshAtByContext)
  forgetEnabledContexts(lifecycle.contextProbeSeq)
  forgetEnabledContexts(lifecycle.hostScopeByContextKey)
  forgetEnabledContexts(lifecycle.failedDetectContextKeys)
  forgetEnabledContexts(lifecycle.refusedContextKeys)
  forgetEnabledContexts(lifecycle.stoppedContextKeys)
  set({
    ...createEmptyLocalDetectedAgentState(),
    localDetectedAgentIdsByContext: keepCompleteInventories(state.localDetectedAgentIdsByContext),
    // A kept inventory's probe is still running, so its loading flag stays with it.
    isDetectingLocalAgentsByContext: keepCompleteInventories(state.isDetectingLocalAgentsByContext),
    isRefreshingLocalAgentsByContext: keepCompleteInventories(
      state.isRefreshingLocalAgentsByContext
    )
  })
}
