import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  localAgentInventoryContextKey,
  localAgentInventoryHostScopeKey
} from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  publishedLocalAgents,
  sameAgentList,
  type LocalAgentInventoryLifecycle
} from './local-agent-inventory-refresh'
import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

/** Minimum age before opening a local agent surface silently revalidates cached inventory. */
const LOCAL_AGENT_INVENTORY_STALE_MS = 30_000

function scopeContextKeys(
  lifecycle: LocalAgentInventoryLifecycle,
  targetScopeKey: string,
  primaryContextKey: string
): string[] {
  const keys = new Set<string>([primaryContextKey])
  for (const [key, scope] of lifecycle.hostScopeByContextKey) {
    if (scope === targetScopeKey) {
      keys.add(key)
    }
  }
  return [...keys]
}

export function refreshStaleLocalAgentInventory(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  lifecycle: LocalAgentInventoryLifecycle,
  worktreeId?: string | null,
  includeDisabled = false
): Promise<void> {
  // Paired web clients route window.api.preflight over remote RPC with an empty-array fallback; skip local revalidation there.
  if (isPairedWebClientWindow()) {
    return Promise.resolve()
  }
  const context = getLocalAgentPreflightContext(get(), undefined, undefined, worktreeId)
  const contextKey = localAgentInventoryContextKey(context, includeDisabled)
  const enabledContextKey = localAgentInventoryContextKey(context)
  const hostScopeKey = localAgentInventoryHostScopeKey(context, includeDisabled)
  const enabledHostScopeKey = localAgentInventoryHostScopeKey(context)
  if (
    lifecycle.detectPromises.has(contextKey) ||
    lifecycle.refreshPromises.has(contextKey) ||
    lifecycle.staleRefreshPromises.has(hostScopeKey) ||
    lifecycle.detectPromises.has(enabledContextKey) ||
    lifecycle.refreshPromises.has(enabledContextKey) ||
    lifecycle.staleRefreshPromises.has(enabledHostScopeKey) ||
    lifecycle.failedDetectContextKeys.has(contextKey) ||
    lifecycle.refusedContextKeys.has(contextKey) ||
    lifecycle.refusedContextKeys.has(enabledContextKey)
  ) {
    return Promise.resolve()
  }
  const existing = get().localDetectedAgentIdsByContext[contextKey]
  if (existing == null) {
    return Promise.resolve()
  }
  const lastFreshAt = lifecycle.lastFreshAtByContext.get(hostScopeKey)
  if (lastFreshAt === undefined || Date.now() - lastFreshAt < LOCAL_AGENT_INVENTORY_STALE_MS) {
    return Promise.resolve()
  }
  const requestGeneration = lifecycle.localDetectionGeneration
  const refreshArgs = includeDisabled ? context : { ...context, enabledOnly: true }
  // Background revalidation: never wakes stopped WSL distros (E9) and never flips isRefreshing* UI flags.
  const pending: Promise<void> = window.api.preflight
    .refreshAgents({ ...refreshArgs, backgroundPreviousAgents: existing })
    .then((result) => {
      const typed = result.agents.filter(isTuiAgent)
      const published = publishedLocalAgents(
        typed,
        includeDisabled,
        get().settings?.disabledTuiAgents
      )
      if (
        requestGeneration !== lifecycle.localDetectionGeneration ||
        lifecycle.staleRefreshPromises.get(hostScopeKey) !== pending
      ) {
        return
      }
      const ownsPublished =
        !includeDisabled ||
        (!lifecycle.detectPromises.has(enabledContextKey) &&
          !lifecycle.refreshPromises.has(enabledContextKey) &&
          lifecycle.staleRefreshPromises.get(enabledHostScopeKey) === pending)
      const state = get()
      const settledAt = Date.now()
      lifecycle.lastFreshAtByContext.set(hostScopeKey, settledAt)
      if (state.localDetectedAgentIdsByContext[contextKey] != null) {
        lifecycle.hostScopeByContextKey.set(contextKey, hostScopeKey)
        lifecycle.failedDetectContextKeys.delete(contextKey)
      }
      if (ownsPublished) {
        lifecycle.lastFreshAtByContext.set(enabledHostScopeKey, settledAt)
        if (state.localDetectedAgentIdsByContext[enabledContextKey] != null) {
          lifecycle.hostScopeByContextKey.set(enabledContextKey, enabledHostScopeKey)
          lifecycle.failedDetectContextKeys.delete(enabledContextKey)
        }
      }
      const reuseIfSame = (current: TuiAgent[] | null | undefined, next: TuiAgent[]): TuiAgent[] =>
        current && !lifecycle.keptThroughFailure.has(current) && sameAgentList(current, next)
          ? current
          : next
      const patchByContext: Record<string, TuiAgent[]> = {}
      let byContextChanged = false
      const applyScope = (scopeKey: string, primaryKey: string, nextIds: TuiAgent[]): void => {
        for (const key of scopeContextKeys(lifecycle, scopeKey, primaryKey)) {
          if (state.localDetectedAgentIdsByContext[key] == null) {
            continue
          }
          if (lifecycle.detectPromises.has(key) || lifecycle.refreshPromises.has(key)) {
            continue
          }
          lifecycle.failedDetectContextKeys.delete(key)
          lifecycle.refusedContextKeys.delete(key)
          lifecycle.stoppedContextKeys.delete(key)
          const current = state.localDetectedAgentIdsByContext[key]
          const resolved = reuseIfSame(current, nextIds)
          if (current !== resolved) {
            patchByContext[key] = resolved
            byContextChanged = true
          }
        }
      }
      applyScope(hostScopeKey, contextKey, typed)
      if (ownsPublished && enabledContextKey !== contextKey) {
        applyScope(enabledHostScopeKey, enabledContextKey, published)
      }
      const legacyScopeMatches =
        lifecycle.detectedContextKey !== null &&
        (lifecycle.detectedContextKey === enabledContextKey ||
          lifecycle.hostScopeByContextKey.get(lifecycle.detectedContextKey) === enabledHostScopeKey)
      const exposeToLegacy =
        ownsPublished &&
        legacyScopeMatches &&
        lifecycle.legacyDetectContextKey === null &&
        lifecycle.legacyRefreshContextKey === null
      const nextLegacyIds = reuseIfSame(state.detectedAgentIds, published)
      const legacyChanged = exposeToLegacy && state.detectedAgentIds !== nextLegacyIds
      if (byContextChanged || legacyChanged) {
        set((latest) => ({
          ...(legacyChanged ? { detectedAgentIds: nextLegacyIds } : {}),
          ...(byContextChanged
            ? {
                localDetectedAgentIdsByContext: {
                  ...latest.localDetectedAgentIdsByContext,
                  ...patchByContext
                }
              }
            : {})
        }))
      }
    })
    .catch(() => {
      // Keep the existing usable cache intact (including when a WSL distro idles out) and cool down retries.
      if (
        requestGeneration === lifecycle.localDetectionGeneration &&
        lifecycle.staleRefreshPromises.get(hostScopeKey) === pending
      ) {
        lifecycle.lastFreshAtByContext.set(hostScopeKey, Date.now())
      }
    })
    .finally(() => {
      if (lifecycle.staleRefreshPromises.get(hostScopeKey) === pending) {
        lifecycle.staleRefreshPromises.delete(hostScopeKey)
      }
      if (includeDisabled && lifecycle.staleRefreshPromises.get(enabledHostScopeKey) === pending) {
        lifecycle.staleRefreshPromises.delete(enabledHostScopeKey)
      }
    })
  lifecycle.staleRefreshPromises.set(hostScopeKey, pending)
  if (includeDisabled) {
    lifecycle.staleRefreshPromises.set(enabledHostScopeKey, pending)
  }
  return pending
}
