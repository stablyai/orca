import type { LocalAgentInventoryScope } from '@/runtime/hosts/preflight/local-preflight-context'
import { haveSameDisabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { dropEnabledLocalAgentInventories } from './local-agent-inventory-invalidation'
import * as contextEviction from './local-agent-context-eviction'
import { getLegacyLoadingPatch } from './local-agent-legacy-loading'
import { markLocalAgentRefusal, refreshLocalAgentInventory } from './local-agent-inventory-refresh'
import type { LocalAgentInventoryLifecycle } from './local-agent-inventory-refresh'
import { createEmptyLocalDetectedAgentState } from './local-detected-agent-store-state'
import type {
  LocalAgentRefreshOptions,
  LocalDetectedAgentState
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
  const lifecycle: LocalAgentInventoryLifecycle = {
    detectPromises: new Map(),
    refreshPromises: new Map(),
    wakeRefreshes: new WeakSet(),
    explicitRefreshes: new WeakSet(),
    refusedContextKeys: new Set(),
    stoppedContextKeys: new Set(),
    keptThroughFailure: new WeakSet(),
    failedDetectContextKeys: new Set(),
    detectedContextKey: null,
    legacyDetectContextKey: null,
    legacyRefreshContextKey: null,
    localDetectionGeneration: 0
  }

  const actions = {
    ...createEmptyLocalDetectedAgentState(),

    readLocalAgentInventory: (id?: LocalAgentInventoryScope) =>
      readLocalAgentInventoryOutcome(
        get(),
        id,
        lifecycle.failedDetectContextKeys,
        lifecycle.keptThroughFailure
      ),
    ensureNativeDetectedAgents: (): Promise<TuiAgent[]> => {
      nativeInventoryRequested = true
      return actions.ensureDetectedAgents(undefined, true)
    },
    refreshNativeDetectedAgents: (): Promise<TuiAgent[]> => {
      nativeInventoryRequested = true
      return refreshLocalAgentInventory(set, get, lifecycle, undefined, false, {}, true)
    },
    ensureAllDetectedAgents: (scope?: LocalAgentInventoryScope): Promise<TuiAgent[]> =>
      actions.ensureDetectedAgents(scope, false, true),
    readLocalAgentInventoryRefusal: (scope?: LocalAgentInventoryScope) => {
      const key = localAgentInventoryContextKey(
        getLocalAgentPreflightContext(get(), undefined, undefined, scope)
      )
      if (!lifecycle.refusedContextKeys.has(key)) {
        return null
      }
      return lifecycle.stoppedContextKeys.has(key) ? 'stopped' : 'unverifiable'
    },
    ensureDetectedAgents: (
      scope?: LocalAgentInventoryScope,
      nativeHost = false,
      includeDisabled = false
    ): Promise<TuiAgent[]> => {
      const isolatedInventory =
        includeDisabled ||
        nativeHost ||
        (scope != null && typeof scope === 'object') ||
        scope === FLOATING_TERMINAL_WORKTREE_ID
      const context = nativeHost
        ? undefined
        : getLocalAgentPreflightContext(get(), undefined, undefined, scope)
      const contextKey = localAgentInventoryContextKey(context, includeDisabled)
      const existing = get().localDetectedAgentIdsByContext[contextKey]
      const inflightRefresh = lifecycle.refreshPromises.get(contextKey)
      if (inflightRefresh) {
        if (!isolatedInventory) {
          lifecycle.legacyRefreshContextKey = contextKey
        }
        return inflightRefresh
      }
      if (existing != null && !lifecycle.failedDetectContextKeys.has(contextKey)) {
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
      // Background detection: main refuses a stopped WSL distro rather than start it (E9).
      const pending = window.api.preflight
        .detectAgents(detectArgs)
        .then((ids) => {
          const typed = ids.filter(isTuiAgent)
          if (
            requestGeneration === lifecycle.localDetectionGeneration &&
            lifecycle.detectPromises.get(contextKey) === pending
          ) {
            lifecycle.refusedContextKeys.delete(contextKey)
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
            lifecycle.failedDetectContextKeys.add(contextKey)
            markLocalAgentRefusal(lifecycle, contextKey, error)
            const exposeToLegacy = lifecycle.legacyDetectContextKey === contextKey
            if (exposeToLegacy) {
              lifecycle.legacyDetectContextKey = null
            }
            set((state) => ({
              ...(exposeToLegacy ? { detectedAgentIds: [], isDetectingAgents: false } : {}),
              localDetectedAgentIdsByContext: {
                ...state.localDetectedAgentIdsByContext,
                [contextKey]: []
              },
              isDetectingLocalAgentsByContext: contextEviction.removeLocalAgentContextEntry(
                state.isDetectingLocalAgentsByContext,
                contextKey
              )
            }))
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
      scope?: LocalAgentInventoryScope,
      options?: LocalAgentRefreshOptions
    ): Promise<TuiAgent[]> => refreshLocalAgentInventory(set, get, lifecycle, scope, true, options),
    refreshDetectedAgents: (scope?: LocalAgentInventoryScope, options?: LocalAgentRefreshOptions) =>
      refreshLocalAgentInventory(set, get, lifecycle, scope, false, options),

    clearLocalDetectedAgentContextsForProjects: (projectIds: readonly string[]) => {
      const eviction = contextEviction.getLocalAgentContextEviction({
        projectIds,
        state: get(),
        internalContextKeys: [
          ...lifecycle.detectPromises.keys(),
          ...lifecycle.refreshPromises.keys(),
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
      for (const contextKey of eviction.removedContextKeys) {
        lifecycle.detectPromises.delete(contextKey)
        lifecycle.refreshPromises.delete(contextKey)
        lifecycle.failedDetectContextKeys.delete(contextKey)
        lifecycle.refusedContextKeys.delete(contextKey)
        lifecycle.stoppedContextKeys.delete(contextKey)
      }
      lifecycle.detectedContextKey = eviction.detectedContextKey
      lifecycle.legacyDetectContextKey = eviction.legacyDetectContextKey
      lifecycle.legacyRefreshContextKey = eviction.legacyRefreshContextKey
      set(eviction.statePatch)
    },

    clearLocalDetectedAgents: () => {
      nativeInventoryRequested = false
      lifecycle.localDetectionGeneration += 1
      lifecycle.detectPromises.clear()
      lifecycle.refreshPromises.clear()
      lifecycle.failedDetectContextKeys.clear()
      lifecycle.refusedContextKeys.clear()
      lifecycle.stoppedContextKeys.clear()
      lifecycle.detectedContextKey = null
      lifecycle.legacyDetectContextKey = null
      lifecycle.legacyRefreshContextKey = null
      set(createEmptyLocalDetectedAgentState())
    }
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
      const reacquireNativeInventory = nativeInventoryRequested
      if (overridesChanged) {
        actions.clearLocalDetectedAgents()
      } else {
        dropEnabledLocalAgentInventories(set, get, lifecycle)
      }
      // Native consumers can remain mounted while workspace consumers reacquire only WSL.
      if (reacquireNativeInventory) {
        void actions.ensureNativeDetectedAgents()
      }
    }
  })
  return actions
}
