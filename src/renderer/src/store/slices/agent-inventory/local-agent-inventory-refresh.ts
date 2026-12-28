import { emitAgentInventoryRefreshed } from './agent-inventory-refresh-events'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { filterEnabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  localAgentInventoryContextKey,
  localAgentInventoryHostScopeKey
} from '@/runtime/hosts/preflight/local-preflight-context-key'
import * as contextEviction from './local-agent-context-eviction'
import { getLegacyLoadingPatch, getSupersededDetectPatch } from './local-agent-legacy-loading'
import {
  isWslDistroNotRunningRefusal,
  isWslDistroStoppedRefusal
} from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { AppStoreGet, AppStoreSet } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  LocalAgentInventoryLifecycle,
  LocalAgentRefreshOptions
} from './local-detected-agent-store-state'

export type { LocalAgentInventoryLifecycle }

export const publishedLocalAgents = (
  typed: TuiAgent[],
  includeDisabled: boolean,
  disabledTuiAgents: readonly TuiAgent[] | undefined
): TuiAgent[] => (includeDisabled ? filterEnabledTuiAgents(typed, disabledTuiAgents) : typed)

export const sameAgentList = (
  existing: readonly TuiAgent[] | null | undefined,
  next: readonly TuiAgent[]
): boolean => {
  if (existing == null || existing.length !== next.length) {
    return false
  }
  const existingSet = new Set(existing)
  return existingSet.size === new Set(next).size && next.every((agent) => existingSet.has(agent))
}

export const isWslPreflightContext = (
  context: ReturnType<typeof getLocalAgentPreflightContext>
): boolean =>
  Boolean(context?.wslDistro || context?.wslDefault) ||
  (context?.projectRuntime?.status === 'resolved' && context.projectRuntime.runtime.kind === 'wsl')

export function refreshLocalAgentInventory(
  set: AppStoreSet,
  get: AppStoreGet,
  lifecycle: LocalAgentInventoryLifecycle,
  worktreeId?: string | null,
  includeDisabled = false,
  options: LocalAgentRefreshOptions = {},
  nativeHost = false
): Promise<TuiAgent[]> {
  const isolatedInventory = nativeHost || worktreeId === FLOATING_TERMINAL_WORKTREE_ID
  const context = nativeHost
    ? undefined
    : getLocalAgentPreflightContext(get(), undefined, undefined, worktreeId)
  const contextKey = localAgentInventoryContextKey(context, includeDisabled)
  const publishedContextKey = localAgentInventoryContextKey(context)
  const hostScopeKey = localAgentInventoryHostScopeKey(context, includeDisabled)
  const publishedHostScopeKey = localAgentInventoryHostScopeKey(context)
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
  const refreshSeq = ++lifecycle.probeSequence
  lifecycle.detectPromises.delete(contextKey)
  lifecycle.contextProbeSeq.set(contextKey, refreshSeq)
  if (includeDisabled) {
    lifecycle.detectPromises.delete(publishedContextKey)
    lifecycle.refreshPromises.delete(publishedContextKey)
    lifecycle.contextProbeSeq.set(publishedContextKey, refreshSeq)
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
        const settledAt = Date.now()
        lifecycle.lastFreshAtByContext.set(contextKey, settledAt)
        lifecycle.hostScopeByContextKey.set(contextKey, hostScopeKey)
        lifecycle.failedDetectContextKeys.delete(contextKey)
        lifecycle.refusedContextKeys.delete(contextKey)
        lifecycle.stoppedContextKeys.delete(contextKey)
        if (ownsPublished) {
          lifecycle.lastFreshAtByContext.set(publishedContextKey, settledAt)
          lifecycle.hostScopeByContextKey.set(publishedContextKey, publishedHostScopeKey)
          lifecycle.failedDetectContextKeys.delete(publishedContextKey)
          lifecycle.refusedContextKeys.delete(publishedContextKey)
          lifecycle.stoppedContextKeys.delete(publishedContextKey)
        }
        const exposeToLegacy =
          lifecycle.legacyRefreshContextKey !== null &&
          settledKeys.has(lifecycle.legacyRefreshContextKey)
        if (exposeToLegacy) {
          lifecycle.legacyRefreshContextKey = null
          lifecycle.detectedContextKey = publishedContextKey
        }
        const reuseIfSame = (
          existing: TuiAgent[] | null | undefined,
          next: TuiAgent[]
        ): TuiAgent[] =>
          existing && !lifecycle.keptThroughFailure.has(existing) && sameAgentList(existing, next)
            ? existing
            : next
        set((state) => {
          const nextContextIds = reuseIfSame(
            state.localDetectedAgentIdsByContext[contextKey],
            typed
          )
          const nextPublishedIds = ownsPublished
            ? reuseIfSame(state.localDetectedAgentIdsByContext[publishedContextKey], published)
            : undefined
          const nextByContext =
            state.localDetectedAgentIdsByContext[contextKey] === nextContextIds &&
            (!ownsPublished ||
              state.localDetectedAgentIdsByContext[publishedContextKey] === nextPublishedIds)
              ? state.localDetectedAgentIdsByContext
              : {
                  ...state.localDetectedAgentIdsByContext,
                  ...(ownsPublished && nextPublishedIds !== undefined
                    ? { [publishedContextKey]: nextPublishedIds }
                    : {}),
                  [contextKey]: nextContextIds
                }
          return {
            ...(exposeToLegacy
              ? {
                  detectedAgentIds: reuseIfSame(state.detectedAgentIds, published),
                  isRefreshingAgents: false,
                  pathSource: result.pathSource,
                  pathFailureReason: result.pathFailureReason
                }
              : {}),
            localDetectedAgentIdsByContext: nextByContext,
            isRefreshingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntries(
              state.isRefreshingLocalAgentsByContext,
              settledKeys
            )
          }
        })
        if (
          options.userInitiated &&
          !isWslPreflightContext(context) &&
          result.modelCatalogsExpired !== false
        ) {
          emitAgentInventoryRefreshed({ kind: 'local' })
        }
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
        const settledAt = Date.now()
        markLocalAgentRefusal(lifecycle, contextKey, error)
        lifecycle.keptThroughFailure.add(fallback)
        const publishedFallback = get().localDetectedAgentIdsByContext[publishedContextKey] ?? []
        if (ownsPublished) {
          lifecycle.keptThroughFailure.add(publishedFallback)
          if (publishedHadUsableCache) {
            lifecycle.lastFreshAtByContext.set(publishedContextKey, settledAt)
          } else {
            lifecycle.failedDetectContextKeys.add(publishedContextKey)
          }
        }
        if (hadUsableCache) {
          lifecycle.lastFreshAtByContext.set(contextKey, settledAt)
        } else {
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

/** Records whether a context's failed probe was refused because its distro is stopped, not a missing agent. */
export function markLocalAgentRefusal(
  lifecycle: Pick<LocalAgentInventoryLifecycle, 'refusedContextKeys' | 'stoppedContextKeys'>,
  contextKey: string,
  error: unknown
): void {
  const toggle = (keys: Set<string>, active: boolean) =>
    active ? keys.add(contextKey) : keys.delete(contextKey)
  toggle(lifecycle.refusedContextKeys, isWslDistroNotRunningRefusal(error))
  toggle(lifecycle.stoppedContextKeys, isWslDistroStoppedRefusal(error))
}
