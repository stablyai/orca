import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  LOCAL_NATIVE_HOST_SCOPE_KEY,
  localAgentInventoryContextKey,
  localAgentInventoryHostScopeKey
} from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  publishedLocalAgents,
  type LocalAgentInventoryLifecycle
} from './local-agent-inventory-refresh'
import {
  isIncompleteAgentList,
  markAgentList,
  readAgentListReply,
  sameAgentList
} from './incomplete-agent-lists'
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
  // Passive stale revalidation only runs on the native host; WSL skips wsl.exe churn until explicit Refresh.
  if (enabledHostScopeKey !== LOCAL_NATIVE_HOST_SCOPE_KEY) {
    return Promise.resolve()
  }
  if (
    lifecycle.detectPromises.has(contextKey) ||
    lifecycle.refreshPromises.has(contextKey) ||
    lifecycle.staleRefreshPromises.has(hostScopeKey) ||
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
  const lastFreshAt = lifecycle.lastFreshAtByContext.get(contextKey)
  // An incomplete list is no finished answer, so every open asks again.
  const fresh =
    !isIncompleteAgentList(existing) &&
    (lastFreshAt === undefined || Date.now() - lastFreshAt < LOCAL_AGENT_INVENTORY_STALE_MS)
  if (fresh) {
    return Promise.resolve()
  }
  const requestGeneration = lifecycle.localDetectionGeneration
  const requestSeq = ++lifecycle.probeSequence
  const refreshArgs = includeDisabled ? context : { ...context, enabledOnly: true }
  // Background revalidation: never wakes stopped WSL distros (E9) and never flips isRefreshing* UI flags.
  const pending: Promise<void> = window.api.preflight
    .refreshAgents({ ...refreshArgs, backgroundPreviousAgents: existing, skipSilentFolders: true })
    .then((result) => {
      const typed = readAgentListReply(result)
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
        !includeDisabled || lifecycle.staleRefreshPromises.get(enabledHostScopeKey) === pending
      const state = get()
      const settledAt = Date.now()
      const reuseIfSame = (current: TuiAgent[] | null | undefined, next: TuiAgent[]): TuiAgent[] =>
        current && !lifecycle.keptThroughFailure.has(current) && sameAgentList(current, next)
          ? current
          : next
      const patchByContext: Record<string, TuiAgent[]> = {}
      const updatedEnabledKeys = new Set<string>()
      let byContextChanged = false
      const applyScope = (
        scopeKey: string,
        primaryKey: string,
        nextIds: TuiAgent[],
        recordEnabled: boolean
      ): void => {
        for (const key of scopeContextKeys(lifecycle, scopeKey, primaryKey)) {
          if (state.localDetectedAgentIdsByContext[key] == null) {
            continue
          }
          if (
            lifecycle.detectPromises.has(key) ||
            lifecycle.refreshPromises.has(key) ||
            (lifecycle.contextProbeSeq.get(key) ?? 0) > requestSeq
          ) {
            continue
          }
          lifecycle.lastFreshAtByContext.set(key, settledAt)
          lifecycle.hostScopeByContextKey.set(key, scopeKey)
          lifecycle.failedDetectContextKeys.delete(key)
          lifecycle.refusedContextKeys.delete(key)
          lifecycle.stoppedContextKeys.delete(key)
          if (recordEnabled) {
            updatedEnabledKeys.add(key)
          }
          const current = state.localDetectedAgentIdsByContext[key]
          const resolved = reuseIfSame(current, nextIds)
          if (current !== resolved) {
            // Give each context its own array so keptThroughFailure on one sibling cannot poison another.
            patchByContext[key] = markAgentList([...nextIds], isIncompleteAgentList(nextIds))
            byContextChanged = true
          }
        }
      }
      applyScope(hostScopeKey, contextKey, typed, !includeDisabled)
      if (ownsPublished && enabledContextKey !== contextKey) {
        applyScope(enabledHostScopeKey, enabledContextKey, published, true)
      }
      const exposeToLegacy =
        ownsPublished &&
        lifecycle.detectedContextKey !== null &&
        updatedEnabledKeys.has(lifecycle.detectedContextKey) &&
        lifecycle.legacyDetectContextKey === null &&
        lifecycle.legacyRefreshContextKey === null
      const nextLegacyIds = reuseIfSame(state.detectedAgentIds, published)
      const legacyChanged = exposeToLegacy && state.detectedAgentIds !== nextLegacyIds
      if (byContextChanged || legacyChanged) {
        set((latest) => ({
          ...(legacyChanged
            ? {
                detectedAgentIds: markAgentList([...published], isIncompleteAgentList(published))
              }
            : {}),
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
        const failedAt = Date.now()
        const state = get()
        const coolDownScope = (scopeKey: string, primaryKey: string): void => {
          for (const key of scopeContextKeys(lifecycle, scopeKey, primaryKey)) {
            if (
              state.localDetectedAgentIdsByContext[key] == null ||
              lifecycle.detectPromises.has(key) ||
              lifecycle.refreshPromises.has(key) ||
              (lifecycle.contextProbeSeq.get(key) ?? 0) > requestSeq
            ) {
              continue
            }
            lifecycle.lastFreshAtByContext.set(key, failedAt)
          }
        }
        coolDownScope(hostScopeKey, contextKey)
        if (
          includeDisabled &&
          lifecycle.staleRefreshPromises.get(enabledHostScopeKey) === pending
        ) {
          coolDownScope(enabledHostScopeKey, enabledContextKey)
        }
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
  if (includeDisabled && !lifecycle.staleRefreshPromises.has(enabledHostScopeKey)) {
    lifecycle.staleRefreshPromises.set(enabledHostScopeKey, pending)
  }
  return pending
}
