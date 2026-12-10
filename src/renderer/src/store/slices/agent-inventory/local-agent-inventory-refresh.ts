import type { LocalAgentInventoryScope } from '@/runtime/hosts/preflight/local-preflight-context'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { filterEnabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import * as contextEviction from './local-agent-context-eviction'
import { getLegacyLoadingPatch, getSupersededDetectPatch } from './local-agent-legacy-loading'
import {
  isWslDistroNotRunningRefusal,
  isWslDistroStoppedRefusal
} from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { LocalAgentRefreshOptions } from './local-detected-agent-store-state'

export type LocalAgentInventoryLifecycle = {
  detectPromises: Map<string, Promise<TuiAgent[]>>
  refreshPromises: Map<string, Promise<TuiAgent[]>>
  /** Refreshes sent as a user act; a background one may be refused for a stopped WSL distro. */
  wakeRefreshes: WeakSet<Promise<TuiAgent[]>>
  explicitRefreshes: WeakSet<Promise<TuiAgent[]>>
  /** Contexts whose last probe the E9 gate refused (distro not running), not a real failure. */
  refusedContextKeys: Set<string>
  /** Of those, the ones WSL said are stopped, rather than not answering whether they run. */
  stoppedContextKeys: Set<string>
  keptThroughFailure: WeakSet<TuiAgent[]>
  failedDetectContextKeys: Set<string>
  detectedContextKey: string | null
  legacyDetectContextKey: string | null
  legacyRefreshContextKey: string | null
  localDetectionGeneration: number
}

export function refreshLocalAgentInventory(
  set: StoreApi<AppState>['setState'],
  get: StoreApi<AppState>['getState'],
  lifecycle: LocalAgentInventoryLifecycle,
  scope?: LocalAgentInventoryScope,
  includeDisabled = false,
  options: LocalAgentRefreshOptions = {},
  nativeHost = false
): Promise<TuiAgent[]> {
  const isolatedInventory =
    nativeHost ||
    (scope != null && typeof scope === 'object') ||
    scope === FLOATING_TERMINAL_WORKTREE_ID
  const context = nativeHost
    ? undefined
    : getLocalAgentPreflightContext(get(), undefined, undefined, scope)
  const contextKey = localAgentInventoryContextKey(context, includeDisabled)
  const publishedContextKey = localAgentInventoryContextKey(context)
  const refreshContextKeys = new Set([contextKey, publishedContextKey])
  const cached = get().localDetectedAgentIdsByContext[contextKey]
  const hadUsableCache = cached != null && !lifecycle.failedDetectContextKeys.has(contextKey)
  const publishedHadUsableCache =
    get().localDetectedAgentIdsByContext[publishedContextKey] != null &&
    !lifecycle.failedDetectContextKeys.has(publishedContextKey)
  const requestGeneration = lifecycle.localDetectionGeneration
  const exposeInflightToLegacy = (): void => {
    if (!isolatedInventory) {
      lifecycle.legacyRefreshContextKey = contextKey
    }
    if (isolatedInventory) {
      return
    }
    const state = get()
    const patch = getLegacyLoadingPatch(
      state,
      lifecycle.detectedContextKey === publishedContextKey,
      'refresh'
    )
    if (patch) {
      set(patch)
    }
  }
  const inflight = lifecycle.refreshPromises.get(contextKey)
  // A refresh click must reach main as a wake, not ride a background refresh it would refuse.
  if (
    inflight &&
    (!options.wakeWslDistro || lifecycle.wakeRefreshes.has(inflight)) &&
    (!options.userInitiated || lifecycle.explicitRefreshes.has(inflight))
  ) {
    exposeInflightToLegacy()
    return inflight
  }
  if (!isolatedInventory) {
    lifecycle.legacyRefreshContextKey = contextKey
  }
  lifecycle.detectPromises.delete(contextKey)
  if (includeDisabled) {
    lifecycle.detectPromises.delete(publishedContextKey)
    lifecycle.refreshPromises.delete(publishedContextKey)
  }
  const clearsLegacyDetect =
    lifecycle.legacyDetectContextKey !== null &&
    refreshContextKeys.has(lifecycle.legacyDetectContextKey)
  if (clearsLegacyDetect) {
    lifecycle.legacyDetectContextKey = null
  }
  set((state) => ({
    ...(isolatedInventory
      ? {}
      : (getLegacyLoadingPatch(
          state,
          lifecycle.detectedContextKey === publishedContextKey,
          'refresh'
        ) ?? {})),
    ...getSupersededDetectPatch(state, refreshContextKeys, clearsLegacyDetect),
    isRefreshingLocalAgentsByContext: {
      ...state.isRefreshingLocalAgentsByContext,
      [contextKey]: true,
      [publishedContextKey]: true
    }
  }))
  const refreshArgs = includeDisabled ? context : { ...context, enabledOnly: true }
  const pending = window.api.preflight
    .refreshAgents({ ...refreshArgs, ...options })
    .then((result) => {
      const typed = result.agents.filter(isTuiAgent)
      const published = includeDisabled
        ? filterEnabledTuiAgents(typed, get().settings?.disabledTuiAgents)
        : typed
      if (
        requestGeneration === lifecycle.localDetectionGeneration &&
        lifecycle.refreshPromises.get(contextKey) === pending
      ) {
        const ownsPublished = ownsPublishedRefresh()
        const settledKeys = ownsPublished ? refreshContextKeys : new Set([contextKey])
        lifecycle.failedDetectContextKeys.delete(contextKey)
        lifecycle.refusedContextKeys.delete(contextKey)
        if (ownsPublished) {
          lifecycle.failedDetectContextKeys.delete(publishedContextKey)
        }
        const exposeToLegacy =
          lifecycle.legacyRefreshContextKey !== null &&
          settledKeys.has(lifecycle.legacyRefreshContextKey)
        if (exposeToLegacy) {
          lifecycle.legacyRefreshContextKey = null
          lifecycle.detectedContextKey = publishedContextKey
        }
        set((state) => ({
          ...(exposeToLegacy
            ? {
                detectedAgentIds: published,
                isRefreshingAgents: false,
                pathSource: result.pathSource,
                pathFailureReason: result.pathFailureReason
              }
            : {}),
          localDetectedAgentIdsByContext: {
            ...state.localDetectedAgentIdsByContext,
            ...(ownsPublished ? { [publishedContextKey]: published } : {}),
            [contextKey]: typed
          },
          isRefreshingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntries(
            state.isRefreshingLocalAgentsByContext,
            settledKeys
          )
        }))
      }
      return typed
    })
    .catch((error: unknown) => {
      const fallback = get().localDetectedAgentIdsByContext[contextKey] ?? []
      if (
        requestGeneration === lifecycle.localDetectionGeneration &&
        lifecycle.refreshPromises.get(contextKey) === pending
      ) {
        const ownsPublished = ownsPublishedRefresh()
        const settledKeys = ownsPublished ? refreshContextKeys : new Set([contextKey])
        markLocalAgentRefusal(lifecycle, contextKey, error)
        lifecycle.keptThroughFailure.add(fallback)
        const publishedFallback = get().localDetectedAgentIdsByContext[publishedContextKey] ?? []
        if (ownsPublished) {
          lifecycle.keptThroughFailure.add(publishedFallback)
          if (!publishedHadUsableCache) {
            lifecycle.failedDetectContextKeys.add(publishedContextKey)
          }
        }
        if (!hadUsableCache) {
          lifecycle.failedDetectContextKeys.add(contextKey)
        }
        const exposeToLegacy =
          lifecycle.legacyRefreshContextKey !== null &&
          settledKeys.has(lifecycle.legacyRefreshContextKey)
        if (exposeToLegacy) {
          lifecycle.legacyRefreshContextKey = null
          if (ownsPublished) {
            lifecycle.detectedContextKey = publishedContextKey
          }
        }
        set((state) => ({
          ...(exposeToLegacy
            ? {
                ...(ownsPublished ? { detectedAgentIds: publishedFallback } : {}),
                isRefreshingAgents: false
              }
            : {}),
          localDetectedAgentIdsByContext: {
            ...state.localDetectedAgentIdsByContext,
            ...(ownsPublished ? { [publishedContextKey]: publishedFallback } : {}),
            [contextKey]: fallback
          },
          isRefreshingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntries(
            state.isRefreshingLocalAgentsByContext,
            settledKeys
          )
        }))
      }
      return fallback
    })
    .finally(() => {
      if (lifecycle.refreshPromises.get(contextKey) === pending) {
        lifecycle.refreshPromises.delete(contextKey)
      }
    })
  const publishedPending = includeDisabled
    ? pending.then(() => get().localDetectedAgentIdsByContext[publishedContextKey] ?? [])
    : pending
  // A dropped or superseded enabled half belongs to someone else; this refresh must not write it.
  const ownsPublishedRefresh = (): boolean =>
    lifecycle.refreshPromises.get(publishedContextKey) === publishedPending
  if (includeDisabled) {
    lifecycle.refreshPromises.set(publishedContextKey, publishedPending)
    void publishedPending.finally(() => {
      if (lifecycle.refreshPromises.get(publishedContextKey) === publishedPending) {
        lifecycle.refreshPromises.delete(publishedContextKey)
      }
    })
  }
  if (options.wakeWslDistro) {
    lifecycle.wakeRefreshes.add(pending)
    lifecycle.wakeRefreshes.add(publishedPending)
  }
  if (options.userInitiated) {
    lifecycle.explicitRefreshes.add(pending)
    lifecycle.explicitRefreshes.add(publishedPending)
  }
  lifecycle.refreshPromises.set(contextKey, pending)
  return pending
}

/** Records whether a context's failed probe was an E9 refusal: a stopped distro, not a missing agent. */
export function markLocalAgentRefusal(
  lifecycle: Pick<LocalAgentInventoryLifecycle, 'refusedContextKeys' | 'stoppedContextKeys'>,
  contextKey: string,
  error: unknown
): void {
  if (isWslDistroNotRunningRefusal(error)) {
    lifecycle.refusedContextKeys.add(contextKey)
  } else {
    lifecycle.refusedContextKeys.delete(contextKey)
  }
  if (isWslDistroStoppedRefusal(error)) {
    lifecycle.stoppedContextKeys.add(contextKey)
  } else {
    lifecycle.stoppedContextKeys.delete(contextKey)
  }
}
