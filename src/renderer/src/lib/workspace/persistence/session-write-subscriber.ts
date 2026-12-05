import type { AppState } from '../../../store/types'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  SESSION_RELEVANT_FIELDS,
  shouldPersistWorkspaceSession,
  type SessionRelevantField
} from './workspace-session'
import { buildWorkspaceSessionPatch } from './workspace-session-patch'
import { buildWorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
import type { WorkspaceSessionFieldEntries } from './workspace-session-acknowledged-entries'
import {
  createTerminalSessionTabsProjection,
  createUnifiedSessionTabsProjection,
  mergePendingSessionFieldScope,
  resolveSessionFieldChangeScope,
  type TitleChangeScope
} from './session-write-tab-changes'
import { createBrowserSessionHandlesProjection } from './browser-session-handles-projection'
import { createUnifiedTabSessionCache } from './workspace-session-unified-tabs'
import {
  createReposSessionOwnershipProjection,
  createWorktreesSessionOwnershipProjection
} from '../ownership/worktree-catalog-ownership-equality'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

type TabsByWorktree = AppState['tabsByWorktree']
type UnifiedTabsByWorktree = AppState['unifiedTabsByWorktree']

export type WorkspaceSessionWrite = {
  patch: WorkspaceSessionPatch
  fields: readonly SessionRelevantField[]
}

type PersistOutcome = Promise<void | { pendingFields?: readonly SessionRelevantField[] }>
type PersistResult = void | PersistOutcome

export type SessionWriteSubscriberDeps = {
  store: {
    subscribe: (listener: (state: AppState) => void) => () => void
    getState: () => AppState
  }
  /** `pendingFields`: accepted but not applied yet (a fenced partition); kept for the next store wake. */
  persist: (payload: WorkspaceSessionWrite) => PersistResult
  persistKeyed?: (
    fields: SessionRelevantField[],
    build: () => WorkspaceSessionFieldEntries | null
  ) => PersistOutcome | null
  onPersistError?: (error: unknown) => void
  onReady?: (controls: { flushNow: () => Promise<void> }) => void
  debounceMs?: number
}

// Expose the real subscriber for mutation-gate tests; unrelated status/usage/title ticks can otherwise silently breach timer budgets.
export function createSessionWriteSubscriber({
  store,
  persist,
  persistKeyed,
  onPersistError,
  onReady,
  debounceMs = 150
}: SessionWriteSubscriberDeps): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let writing = false
  let inFlightWrite: Promise<void> = Promise.resolve()
  // Every store update fires this subscriber; gate unrelated ticks before debounce/payload work (formerly 70–110ms). Durable tab projections retain identity for display-only frames but refresh on real session changes; null permits the first write.
  let prev: Record<string, unknown> | null = null
  let prevTerminalTabs: TabsByWorktree | null = null
  let prevUnifiedTabs: UnifiedTabsByWorktree | null = null
  // prev holds projected maps; retain raw identities separately for the allocation-free scan.
  let prevTabsSource: TabsByWorktree | null = null
  let prevUnifiedTabsSource: UnifiedTabsByWorktree | null = null
  let prevBrowserHandlesSource: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let prevReposSource: AppState['repos'] | null = null
  let prevWorktreesSource: AppState['worktreesByRepo'] | null = null
  // Rejected fields rejoin the pending writes as whole fields.
  const pendingChangedFields = new Map<SessionRelevantField, TitleChangeScope | 'whole'>()
  const markPending = (field: SessionRelevantField, scope: TitleChangeScope | 'whole'): void =>
    mergePendingSessionFieldScope(pendingChangedFields, field, scope)
  // Accepted but not applied (a fenced partition): they ride along with the next real session change.
  const deferredFields = new Set<SessionRelevantField>()
  const terminalTabsProjection = createTerminalSessionTabsProjection()
  const unifiedTabsProjection = createUnifiedSessionTabsProjection()
  const browserHandlesProjection = createBrowserSessionHandlesProjection()
  const reposOwnershipProjection = createReposSessionOwnershipProjection<AppState['repos']>()
  const worktreesOwnershipProjection =
    createWorktreesSessionOwnershipProjection<AppState['worktreesByRepo']>()
  const unifiedTabSessionCache = createUnifiedTabSessionCache()
  const flushPendingWrite = (): void => {
    timer = null
    if (disposed || writing || pendingChangedFields.size === 0) {
      return
    }
    // Build from live getState, not the scheduled snapshot; future payload inputs outside the timer-gated fields must not silently persist stale values.
    const fresh = store.getState()
    // Closed persistence gates defer without discarding pending fields; the next store update rearms, with no timer churn while closed.
    if (!shouldPersistWorkspaceSession(fresh)) {
      return
    }
    const changed = new Map(pendingChangedFields)
    const fields = [...changed.keys()]
    pendingChangedFields.clear()
    writing = true
    const settle = (
      failed: boolean,
      error?: unknown,
      pendingFields: readonly SessionRelevantField[] = []
    ): void => {
      writing = false
      if (disposed) {
        return
      }
      for (const field of pendingFields) {
        deferredFields.add(field)
      }
      if (failed) {
        for (const field of fields) {
          markPending(field, 'whole')
        }
        // A rejection waits for the next store wake, not a retry loop.
        onPersistError?.(error)
      } else if (pendingChangedFields.size > 0) {
        // A real change is already queued: it carries the deferred fields too.
        for (const field of deferredFields) {
          markPending(field, 'whole')
        }
        deferredFields.clear()
        armFlushTimer()
      }
    }
    try {
      const result = persistChangedKeys(fresh, changed) ?? persistWhole(fresh, fields)
      if (result && typeof result.then === 'function') {
        inFlightWrite = result.then(
          (outcome) => settle(false, undefined, outcome?.pendingFields),
          (error: unknown) => settle(true, error)
        )
      } else {
        settle(false)
      }
    } catch (error) {
      settle(true, error)
    }
  }

  const persistChangedKeys = (
    fresh: AppState,
    changed: ReadonlyMap<SessionRelevantField, TitleChangeScope | 'whole'>
  ): PersistOutcome | null => {
    if (!persistKeyed) {
      return null
    }
    const scopes = new Map<SessionRelevantField, TitleChangeScope>()
    for (const [field, scope] of changed) {
      if (scope === 'whole') {
        return null
      }
      scopes.set(field, scope)
    }
    try {
      return persistKeyed([...scopes.keys()], () =>
        buildWorkspaceSessionKeyedWrite(fresh, scopes, unifiedTabSessionCache)
      )
    } catch (error) {
      // The whole path rebuilds every key, so a keyed failure costs only this write's speed.
      onPersistError?.(error)
      return null
    }
  }

  const persistWhole = (
    fresh: AppState,
    fields: readonly SessionRelevantField[]
  ): PersistResult | null => {
    const patch = buildWorkspaceSessionPatch(fresh, fields, unifiedTabSessionCache)
    return Object.keys(patch).length === 0 ? null : persist({ patch, fields })
  }

  const armFlushTimer = (): void => {
    if (disposed || writing) {
      return
    }
    if (timer !== null) {
      clearTimeout(timer)
    }
    timer = setTimeout(flushPendingWrite, debounceMs)
  }

  /** Scan raw relevant identities without allocation. For projected maps, unchanged source implies unchanged projection; changed sources still pass through full projected comparison. */
  const hasSessionFieldIdentityChange = (state: AppState): boolean => {
    if (prev === null) {
      return true
    }
    const worktreesByRepo = selectWorktreesByRepo(state)
    for (const key of SESSION_RELEVANT_FIELDS) {
      const unchanged =
        key === 'tabsByWorktree'
          ? state.tabsByWorktree === prevTabsSource
          : key === 'unifiedTabsByWorktree'
            ? state.unifiedTabsByWorktree === prevUnifiedTabsSource
            : key === 'remoteBrowserPageHandlesByPageId'
              ? state.remoteBrowserPageHandlesByPageId === prevBrowserHandlesSource
              : key === 'repos'
                ? state.repos === prevReposSource
                : key === 'worktreesByRepo'
                  ? worktreesByRepo === prevWorktreesSource
                  : prev[key] === state[key]
      if (!unchanged) {
        return true
      }
    }
    return false
  }

  const evaluateSessionState = (state: AppState): void => {
    if (!shouldPersistWorkspaceSession(state)) {
      return
    }
    // Most store writes touch no session fields; scan identities before allocating snapshots/changed lists.
    if (!hasSessionFieldIdentityChange(state)) {
      if (pendingChangedFields.size === 0) {
        return
      }
      // An unrelated update may wake a deferred write but must never reset an armed debounce.
      if (timer !== null) {
        return
      }
      armFlushTimer()
      return
    }
    const worktreesByRepo = selectWorktreesByRepo(state)
    const terminalTabs = terminalTabsProjection.project(state.tabsByWorktree)
    const unifiedTabs = unifiedTabsProjection.project(state.unifiedTabsByWorktree)
    const next: Record<string, unknown> = {}
    for (const key of SESSION_RELEVANT_FIELDS) {
      const value = state[key]
      next[key] =
        key === 'tabsByWorktree'
          ? terminalTabs
          : key === 'unifiedTabsByWorktree'
            ? unifiedTabs
            : key === 'remoteBrowserPageHandlesByPageId'
              ? browserHandlesProjection(state.remoteBrowserPageHandlesByPageId)
              : key === 'repos'
                ? reposOwnershipProjection(state.repos)
                : key === 'worktreesByRepo'
                  ? worktreesOwnershipProjection(worktreesByRepo)
                  : value
    }
    const changedFields =
      prev === null
        ? [...SESSION_RELEVANT_FIELDS]
        : SESSION_RELEVANT_FIELDS.filter((key) => prev?.[key] !== next[key])
    for (const field of changedFields) {
      markPending(
        field,
        resolveSessionFieldChangeScope({
          field,
          persistKeyed: Boolean(persistKeyed),
          prevTerminalTabs,
          terminalTabs,
          prevTabsSource,
          tabsSource: state.tabsByWorktree,
          prevUnifiedTabs,
          unifiedTabs,
          prevUnifiedTabsSource,
          unifiedTabsSource: state.unifiedTabsByWorktree
        })
      )
    }
    // Equivalent projections still consume the new source identities.
    prevTabsSource = state.tabsByWorktree
    prevUnifiedTabsSource = state.unifiedTabsByWorktree
    prevTerminalTabs = terminalTabs
    prevUnifiedTabs = unifiedTabs
    prevBrowserHandlesSource = state.remoteBrowserPageHandlesByPageId
    prevReposSource = state.repos
    prevWorktreesSource = worktreesByRepo
    if (changedFields.length === 0 && pendingChangedFields.size === 0) {
      return
    }
    prev = next
    if (changedFields.length > 0) {
      for (const field of deferredFields) {
        markPending(field, 'whole')
      }
      deferredFields.clear()
    }
    // Unrelated updates may wake deferred writes but must not reset an armed debounce and recreate reset storms.
    if (timer !== null && changedFields.length === 0) {
      return
    }
    armFlushTimer()
  }

  const flushNow = async (): Promise<void> => {
    if (disposed) {
      return
    }
    evaluateSessionState(store.getState())
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (writing) {
      await inFlightWrite
    }
    if (!disposed && pendingChangedFields.size > 0) {
      flushPendingWrite()
      if (writing) {
        await inFlightWrite
      }
    }
  }
  onReady?.({ flushNow })

  // Seed the initial full write from current state when the gate is already open; unchanged catalogs no longer guarantee an incidental wake tick.
  evaluateSessionState(store.getState())
  const unsub = store.subscribe(evaluateSessionState)

  return () => {
    disposed = true
    unsub()
    if (timer !== null) {
      clearTimeout(timer)
    }
    pendingChangedFields.clear()
  }
}
