import { haveSameDisabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  localAgentInventoryContextKey,
  localAgentInventoryHostScopeKey
} from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  clearLocalAgentLifecycle,
  deleteLocalAgentLifecycleContexts,
  dropEnabledLocalAgentInventories
} from './local-agent-inventory-invalidation'
import * as contextEviction from './local-agent-context-eviction'
import { getLegacyLoadingPatch } from './local-agent-legacy-loading'
import {
  isWslPreflightContext,
  markLocalAgentRefusal,
  refreshLocalAgentInventory
} from './local-agent-inventory-refresh'
import { refreshStaleLocalAgentInventory } from './local-agent-inventory-stale-refresh'
import {
  createEmptyLocalDetectedAgentState,
  createLocalAgentLifecycle,
  type DetectedAgentWake,
  type LocalAgentRefreshOptions,
  type LocalDetectedAgentState
} from './local-detected-agent-store-state'
import { readLocalAgentInventoryOutcome } from './local-agent-inventory-outcome'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

function haveSameCommandOverrides(
  a: Partial<Record<string, string>> | undefined,
  b: Partial<Record<string, string>> | undefined
): boolean {
  if (a === b) {
    return true
  }
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])
  return [...keys].every((key) => (a?.[key]?.trim() ?? '') === (b?.[key]?.trim() ?? ''))
}

type LocalDetectedAgentStateCreator = StateCreator<AppState, [], [], LocalDetectedAgentState>

export const createLocalDetectedAgentState: LocalDetectedAgentStateCreator = (set, get, store) => {
  let nativeInventoryRequested = false
  const lifecycle = createLocalAgentLifecycle()

  const hasLocalAgentInventoryFailed = (key: string, ids: TuiAgent[]): boolean =>
    lifecycle.failedDetectContextKeys.has(key) || lifecycle.keptThroughFailure.has(ids)

  const actions = {
    ...createEmptyLocalDetectedAgentState(),

    hasLocalAgentInventoryFailed,
    readLocalAgentInventory: (id?: string | null) =>
      readLocalAgentInventoryOutcome(get(), id, hasLocalAgentInventoryFailed),
    ensureNativeDetectedAgents: (): Promise<TuiAgent[]> => {
      nativeInventoryRequested = true
      return actions.ensureDetectedAgents(undefined, { nativeHost: true })
    },
    refreshNativeDetectedAgents: (): Promise<TuiAgent[]> => {
      nativeInventoryRequested = true
      return refreshLocalAgentInventory(set, get, lifecycle, undefined, false, {}, true)
    },
    ensureAllDetectedAgents: (
      worktreeId?: string | null,
      nativeHost = false
    ): Promise<TuiAgent[]> =>
      actions.ensureDetectedAgents(worktreeId, { nativeHost, includeDisabled: true }),
    readLocalAgentInventoryRefusal: (worktreeId?: string | null) => {
      const key = localAgentInventoryContextKey(
        getLocalAgentPreflightContext(get(), undefined, undefined, worktreeId)
      )
      if (!lifecycle.refusedContextKeys.has(key)) {
        return null
      }
      return lifecycle.stoppedContextKeys.has(key) ? 'stopped' : 'unverifiable'
    },
    ensureDetectedAgents: (
      worktreeId?: string | null,
      {
        nativeHost = false,
        includeDisabled = false,
        wakeWslDistro
      }: DetectedAgentWake & { nativeHost?: boolean; includeDisabled?: boolean } = {}
    ): Promise<TuiAgent[]> => {
      const isolatedInventory =
        includeDisabled || nativeHost || worktreeId === FLOATING_TERMINAL_WORKTREE_ID
      const context = nativeHost
        ? undefined
        : getLocalAgentPreflightContext(get(), undefined, undefined, worktreeId)
      const contextKey = localAgentInventoryContextKey(context, includeDisabled)
      const hostScopeKey = localAgentInventoryHostScopeKey(context, includeDisabled)
      const existing = get().localDetectedAgentIdsByContext[contextKey]
      const healthy = existing != null && !hasLocalAgentInventoryFailed(contextKey, existing)
      // A click never rides a check main may refuse, nor settles for the empty list one left.
      if (wakeWslDistro && (!healthy || !existing.length) && isWslPreflightContext(context)) {
        const wake = { wakeWslDistro }
        return refreshLocalAgentInventory(set, get, lifecycle, worktreeId, includeDisabled, wake)
      }
      const inflightRefresh = lifecycle.refreshPromises.get(contextKey)
      if (inflightRefresh) {
        if (!isolatedInventory) {
          lifecycle.legacyRefreshContextKey = contextKey
        }
        return inflightRefresh
      }
      if (healthy) {
        if (!isolatedInventory) {
          lifecycle.detectedContextKey = contextKey
          const state = get()
          if (state.detectedAgentIds !== existing || state.isDetectingAgents) {
            set({ detectedAgentIds: existing, isDetectingAgents: false })
          }
        }
        return Promise.resolve(existing)
      }
      const requestGeneration = lifecycle.localDetectionGeneration
      const exposeInflightToLegacy = (): void => {
        if (!isolatedInventory) {
          lifecycle.legacyDetectContextKey = contextKey
        }
        if (isolatedInventory) {
          return
        }
        const state = get()
        const patch = getLegacyLoadingPatch(
          state,
          lifecycle.detectedContextKey === contextKey,
          'detect'
        )
        if (patch) {
          set(patch)
        }
      }
      const inflight = lifecycle.detectPromises.get(contextKey)
      if (inflight) {
        exposeInflightToLegacy()
        return inflight
      }
      if (!isolatedInventory) {
        lifecycle.legacyDetectContextKey = contextKey
      }
      lifecycle.contextProbeSeq.set(contextKey, ++lifecycle.probeSequence)
      set((state) => ({
        ...(isolatedInventory
          ? {}
          : (getLegacyLoadingPatch(state, lifecycle.detectedContextKey === contextKey, 'detect') ??
            {})),
        localDetectedAgentIdsByContext: {
          ...state.localDetectedAgentIdsByContext,
          [contextKey]: existing ?? null
        },
        isDetectingLocalAgentsByContext: {
          ...state.isDetectingLocalAgentsByContext,
          [contextKey]: true
        }
      }))
      const detectArgs = includeDisabled ? context : { ...context, enabledOnly: true }
      // Background detection: main refuses a stopped WSL distro rather than start it.
      const pending = window.api.preflight
        .detectAgents(detectArgs)
        .then((ids) => {
          const typed = ids.filter(isTuiAgent)
          if (
            requestGeneration === lifecycle.localDetectionGeneration &&
            lifecycle.detectPromises.get(contextKey) === pending
          ) {
            lifecycle.lastFreshAtByContext.set(contextKey, Date.now())
            lifecycle.hostScopeByContextKey.set(contextKey, hostScopeKey)
            lifecycle.refusedContextKeys.delete(contextKey)
            lifecycle.stoppedContextKeys.delete(contextKey)
            lifecycle.failedDetectContextKeys.delete(contextKey)
            const exposeToLegacy = lifecycle.legacyDetectContextKey === contextKey
            if (exposeToLegacy) {
              lifecycle.legacyDetectContextKey = null
              lifecycle.detectedContextKey = contextKey
            }
            set((state) => ({
              ...(exposeToLegacy ? { detectedAgentIds: typed, isDetectingAgents: false } : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: typed
              },
              isDetectingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isDetectingLocalAgentsByContext,
                contextKey
              )
            }))
          }
          return typed
        })
        .catch((error: unknown): TuiAgent[] => {
          if (
            requestGeneration === lifecycle.localDetectionGeneration &&
            lifecycle.detectPromises.get(contextKey) === pending
          ) {
            const fallback = existing ?? []
            if (existing == null) {
              lifecycle.failedDetectContextKeys.add(contextKey)
            }
            markLocalAgentRefusal(lifecycle, contextKey, error)
            const exposeToLegacy = lifecycle.legacyDetectContextKey === contextKey
            if (exposeToLegacy) {
              lifecycle.legacyDetectContextKey = null
            }
            set((state) => ({
              ...(exposeToLegacy ? { detectedAgentIds: fallback, isDetectingAgents: false } : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: fallback
              },
              isDetectingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isDetectingLocalAgentsByContext,
                contextKey
              )
            }))
            return fallback
          }
          return []
        })
        .finally(() => {
          if (lifecycle.detectPromises.get(contextKey) === pending) {
            lifecycle.detectPromises.delete(contextKey)
          }
        })
      lifecycle.detectPromises.set(contextKey, pending)
      return pending
    },

    refreshAllDetectedAgents: (
      worktreeId?: string | null,
      options?: LocalAgentRefreshOptions
    ): Promise<TuiAgent[]> =>
      refreshLocalAgentInventory(set, get, lifecycle, worktreeId, true, options),
    refreshDetectedAgents: (worktreeId?: string | null, options?: LocalAgentRefreshOptions) =>
      refreshLocalAgentInventory(set, get, lifecycle, worktreeId, false, options),

    refreshDetectedAgentsIfStale: (worktreeId?: string | null, includeDisabled = false) =>
      refreshStaleLocalAgentInventory(set, get, lifecycle, worktreeId, includeDisabled),

    clearLocalDetectedAgentContextsForProjects: (projectIds: readonly string[]) => {
      const eviction = contextEviction.getLocalAgentContextEviction({
        projectIds,
        state: get(),
        internalContextKeys: [
          ...lifecycle.detectPromises.keys(),
          ...lifecycle.refreshPromises.keys(),
          ...lifecycle.lastFreshAtByContext.keys(),
          ...lifecycle.contextProbeSeq.keys(),
          ...lifecycle.hostScopeByContextKey.keys(),
          ...lifecycle.failedDetectContextKeys,
          ...lifecycle.refusedContextKeys
        ],
        detectedContextKey: lifecycle.detectedContextKey,
        legacyDetectContextKey: lifecycle.legacyDetectContextKey,
        legacyRefreshContextKey: lifecycle.legacyRefreshContextKey
      })
      if (!eviction) {
        return
      }
      deleteLocalAgentLifecycleContexts(lifecycle, eviction.removedContextKeys)
      lifecycle.detectedContextKey = eviction.detectedContextKey
      lifecycle.legacyDetectContextKey = eviction.legacyDetectContextKey
      lifecycle.legacyRefreshContextKey = eviction.legacyRefreshContextKey
      set(eviction.statePatch)
    },

    clearLocalDetectedAgents: () => {
      nativeInventoryRequested = false
      clearLocalAgentLifecycle(lifecycle)
      set(createEmptyLocalDetectedAgentState())
    }
  }
  let lastSearch = Promise.resolve()
  let searchQueued = false
  /** One search at a time; switches changed during it share the next one. */
  const searchEnabledAgents = (): void => {
    if (searchQueued) {
      return
    }
    searchQueued = true
    const search = async (): Promise<void> => {
      searchQueued = false
      const native = nativeInventoryRequested && actions.ensureNativeDetectedAgents()
      // A settings change is no reason to run anything in a WSL distro.
      const inDistro = isWslPreflightContext(getLocalAgentPreflightContext(get()))
      await Promise.all([native, !inDistro && actions.ensureDetectedAgents()])
    }
    lastSearch = lastSearch
      .then(search)
      .catch((error) => console.warn('[agents] search after a switch failed', error))
  }
  store.subscribe((state, previous) => {
    // Settings hydration is not an edit; detection already ran with the persisted overrides.
    const overridesChanged =
      previous.settings != null &&
      !haveSameCommandOverrides(
        state.settings?.agentCmdOverrides,
        previous.settings?.agentCmdOverrides
      )
    if (
      !overridesChanged &&
      state.settings?.disabledTuiAgents === previous.settings?.disabledTuiAgents
    ) {
      return
    }
    // Detection probes command overrides, so a changed override invalidates every local inventory.
    if (
      overridesChanged ||
      !haveSameDisabledTuiAgents(
        state.settings?.disabledTuiAgents,
        previous.settings?.disabledTuiAgents
      )
    ) {
      if (!overridesChanged) {
        dropEnabledLocalAgentInventories(set, get, lifecycle)
        searchEnabledAgents()
        return
      }
      const reacquireNativeInventory = nativeInventoryRequested
      actions.clearLocalDetectedAgents()
      // Native consumers can remain mounted while workspace consumers reacquire only WSL.
      if (reacquireNativeInventory) {
        void actions.ensureNativeDetectedAgents()
      }
    }
  })
  return actions
}
