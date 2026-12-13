import type { AppState } from '../../../store/types'
import {
  SESSION_RELEVANT_FIELDS,
  shouldPersistWorkspaceSession,
  type SessionRelevantField
} from './workspace-session'
import type { WorkspaceSessionKeyedWrite } from './workspace-session-keyed-write'
import {
  createTerminalSessionTabsProjection,
  createUnifiedSessionTabsProjection,
  resolveSessionFieldChangeScope
} from './session-write-tab-changes'
import { createBrowserSessionHandlesProjection } from './browser-session-handles-projection'
import {
  createReposSessionOwnershipProjection,
  createWorktreesSessionOwnershipProjection
} from '../ownership/worktree-catalog-ownership-equality'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  createSessionWriteFlushRunner,
  type PersistOutcome,
  type PersistResult,
  type WorkspaceSessionWrite
} from './session-write-flush-runner'
import { isFrozenPureClientOnlyFieldChange } from './pure-client-frozen-field-skip'
import { onPureClientPartitionUnfrozen } from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  projectLastKnownRelayPtyIdForSession,
  projectPtyIdsByTabIdForSession
} from './main-owned-terminal-layout-keyed'
import { UNIFIED_TITLE_SCOPE } from './workspace-session-title-partitions'

export type { WorkspaceSessionWrite }

type TabsByWorktree = AppState['tabsByWorktree']
type UnifiedTabsByWorktree = AppState['unifiedTabsByWorktree']

const SEAM_PTY_IDS_SESSION_FIELDS = ['ptyIdsByTabId'] as const
const [PTY_IDS_SESSION_FIELD] = SEAM_PTY_IDS_SESSION_FIELDS

export type SessionWriteSubscriberDeps = {
  store: {
    subscribe: (listener: (state: AppState) => void) => () => void
    getState: () => AppState
  }
  /** `pendingFields`: accepted but not applied yet (a fenced partition); kept for the next store wake. */
  persist: (payload: WorkspaceSessionWrite) => PersistResult
  persistKeyed?: (
    fields: SessionRelevantField[],
    build: () => WorkspaceSessionKeyedWrite | null
  ) => PersistOutcome | null
  onPersistError?: (error: unknown) => void
  onPureClientUnfrozen?: (environmentId: string) => void
  onReady?: (controls: {
    flushNow: () => Promise<void>
    resumeAfterHold: () => void
    runHydration: (apply: () => void) => void
    runUnifiedTabBaselineUpdate: (apply: () => void) => void
  }) => void
  isWriteHeld?: () => boolean
  waitForWriteHold?: () => Promise<void>
  debounceMs?: number
}

// Expose the real subscriber for mutation-gate tests; unrelated status/usage/title ticks can otherwise silently breach timer budgets.
export function createSessionWriteSubscriber({
  store,
  persist,
  persistKeyed,
  onPersistError,
  onPureClientUnfrozen,
  onReady,
  isWriteHeld,
  waitForWriteHold,
  debounceMs = 150
}: SessionWriteSubscriberDeps): () => void {
  let hydrating = false
  // Every store update fires this subscriber; gate unrelated ticks before debounce/payload work (formerly 70–110ms). Durable tab projections retain identity for display-only frames but refresh on real session changes; null permits the first write.
  let prev: Record<string, unknown> | null = null
  let prevTerminalTabs: TabsByWorktree | null = null
  let prevUnifiedTabs: UnifiedTabsByWorktree | null = null
  let prevPtyIds: AppState['ptyIdsByTabId'] | null = null
  let prevLastKnownRelay: AppState['lastKnownRelayPtyIdByTabId'] | null = null
  // prev holds projected maps; retain raw identities separately for the allocation-free scan.
  let prevTabsSource: TabsByWorktree | null = null
  let prevUnifiedTabsSource: UnifiedTabsByWorktree | null = null
  let prevPtyIdsSource: AppState['ptyIdsByTabId'] | null = null
  let prevLastKnownRelaySource: AppState['lastKnownRelayPtyIdByTabId'] | null = null
  let prevBrowserHandlesSource: AppState['remoteBrowserPageHandlesByPageId'] | null = null
  let prevReposSource: AppState['repos'] | null = null
  let prevWorktreesSource: AppState['worktreesByRepo'] | null = null
  const terminalTabsProjection = createTerminalSessionTabsProjection()
  const unifiedTabsProjection = createUnifiedSessionTabsProjection()
  const browserHandlesProjection = createBrowserSessionHandlesProjection()
  const reposOwnershipProjection = createReposSessionOwnershipProjection<AppState['repos']>()
  const worktreesOwnershipProjection =
    createWorktreesSessionOwnershipProjection<AppState['worktreesByRepo']>()

  /** Scan raw relevant identities without allocation. For projected maps, unchanged source implies unchanged projection; changed sources still pass through full projected comparison. */
  const hasSessionFieldIdentityChange = (state: AppState): boolean => {
    if (prev === null) {
      return true
    }
    const worktrees = selectWorktreesByRepo(state)
    for (const key of SESSION_RELEVANT_FIELDS) {
      const unchanged =
        key === 'tabsByWorktree'
          ? state.tabsByWorktree === prevTabsSource
          : key === 'unifiedTabsByWorktree'
            ? state.unifiedTabsByWorktree === prevUnifiedTabsSource
            : key === PTY_IDS_SESSION_FIELD
              ? state.ptyIdsByTabId === prevPtyIdsSource
              : key === 'lastKnownRelayPtyIdByTabId'
                ? state.lastKnownRelayPtyIdByTabId === prevLastKnownRelaySource
                : key === 'remoteBrowserPageHandlesByPageId'
                  ? state.remoteBrowserPageHandlesByPageId === prevBrowserHandlesSource
                  : key === 'repos'
                    ? state.repos === prevReposSource
                    : key === 'worktreesByRepo'
                      ? worktrees === prevWorktreesSource
                      : prev[key] === state[key]
      if (!unchanged) {
        return true
      }
    }
    return false
  }

  const projectState = (state: AppState) => {
    const worktrees = selectWorktreesByRepo(state)
    const terminalTabs = terminalTabsProjection.project(state.tabsByWorktree)
    const unifiedTabs = unifiedTabsProjection.project(state.unifiedTabsByWorktree)
    const ptyIds = projectPtyIdsByTabIdForSession(prevPtyIdsSource, prevPtyIds, state.ptyIdsByTabId)
    const lastKnownRelay = projectLastKnownRelayPtyIdForSession(
      prevLastKnownRelaySource,
      prevLastKnownRelay,
      state.lastKnownRelayPtyIdByTabId,
      prevTabsSource,
      state.tabsByWorktree,
      state.ptyIdsByTabId
    )
    const next: Record<string, unknown> = {}
    for (const key of SESSION_RELEVANT_FIELDS) {
      const value = state[key]
      next[key] =
        key === 'tabsByWorktree'
          ? terminalTabs
          : key === 'unifiedTabsByWorktree'
            ? unifiedTabs
            : key === PTY_IDS_SESSION_FIELD
              ? ptyIds
              : key === 'lastKnownRelayPtyIdByTabId'
                ? lastKnownRelay
                : key === 'remoteBrowserPageHandlesByPageId'
                  ? browserHandlesProjection(state.remoteBrowserPageHandlesByPageId)
                  : key === 'repos'
                    ? reposOwnershipProjection(state.repos)
                    : key === 'worktreesByRepo'
                      ? worktreesOwnershipProjection(worktrees)
                      : value
    }
    return { worktrees, terminalTabs, unifiedTabs, ptyIds, lastKnownRelay, next }
  }

  const recordBaselineSources = (
    state: AppState,
    projected: ReturnType<typeof projectState>
  ): void => {
    prevTabsSource = state.tabsByWorktree
    prevUnifiedTabsSource = state.unifiedTabsByWorktree
    prevTerminalTabs = projected.terminalTabs
    prevUnifiedTabs = projected.unifiedTabs
    prevPtyIdsSource = state.ptyIdsByTabId
    prevPtyIds = projected.ptyIds
    prevLastKnownRelaySource = state.lastKnownRelayPtyIdByTabId
    prevLastKnownRelay = projected.lastKnownRelay
    prevBrowserHandlesSource = state.remoteBrowserPageHandlesByPageId
    prevReposSource = state.repos
    prevWorktreesSource = projected.worktrees
  }

  const evaluateSessionState = (state: AppState): void => {
    if (hydrating || !shouldPersistWorkspaceSession(state)) {
      return
    }
    // Most store writes touch no session fields; scan identities before allocating snapshots/changed lists.
    if (!hasSessionFieldIdentityChange(state)) {
      if (!runner.hasPending()) {
        return
      }
      // An unrelated update may wake a deferred write but must never reset an armed debounce.
      if (runner.hasTimer()) {
        return
      }
      runner.armFlushTimer()
      return
    }
    const projected = projectState(state)
    const rawChangedFields =
      prev === null
        ? [...SESSION_RELEVANT_FIELDS]
        : SESSION_RELEVANT_FIELDS.filter((key) => prev?.[key] !== projected.next[key])
    const changedFields =
      prev === null
        ? rawChangedFields
        : rawChangedFields.filter(
            (field) =>
              !isFrozenPureClientOnlyFieldChange({
                field,
                prevFields: prev,
                nextFields: projected.next,
                prevTabsSource,
                tabsSource: state.tabsByWorktree,
                prevUnifiedTabsSource,
                unifiedTabsSource: state.unifiedTabsByWorktree,
                state
              })
          )
    for (const field of changedFields) {
      runner.markPending(
        field,
        resolveSessionFieldChangeScope({
          field,
          persistKeyed: Boolean(persistKeyed),
          prevFields: prev,
          nextFields: projected.next,
          prevTerminalTabs,
          terminalTabs: projected.terminalTabs,
          prevTabsSource,
          tabsSource: state.tabsByWorktree,
          prevUnifiedTabs,
          unifiedTabs: projected.unifiedTabs,
          prevUnifiedTabsSource,
          unifiedTabsSource: state.unifiedTabsByWorktree
        })
      )
    }
    // Equivalent projections still consume the new source identities.
    recordBaselineSources(state, projected)
    if (changedFields.length === 0 && !runner.hasPending()) {
      prev = projected.next
      return
    }
    prev = projected.next
    if (changedFields.length > 0) {
      runner.carryDeferredFields()
    }
    // Unrelated updates may wake deferred writes but must not reset an armed debounce and recreate reset storms.
    if (runner.hasTimer() && changedFields.length === 0) {
      return
    }
    runner.armFlushTimer()
  }

  const runner = createSessionWriteFlushRunner({
    store,
    persist,
    persistKeyed,
    onPersistError,
    isWriteHeld,
    waitForWriteHold,
    debounceMs,
    evaluateState: evaluateSessionState
  })

  const runHydration = (apply: () => void): void => {
    hydrating = true
    try {
      apply()
      if (!runner.isDisposed()) {
        const fresh = store.getState()
        const projected = projectState(fresh)
        recordBaselineSources(fresh, projected)
        prev = projected.next
      }
    } finally {
      hydrating = false
    }
  }

  const runUnifiedTabBaselineUpdate = (apply: () => void): void => {
    hydrating = true
    try {
      apply()
      if (!runner.isDisposed() && prev !== null) {
        const fresh = store.getState()
        const unifiedTabs = unifiedTabsProjection.project(fresh.unifiedTabsByWorktree)
        prevUnifiedTabsSource = fresh.unifiedTabsByWorktree
        prevUnifiedTabs = unifiedTabs
        prev = { ...prev, [UNIFIED_TITLE_SCOPE]: unifiedTabs }
      }
    } finally {
      hydrating = false
    }
  }

  onReady?.({
    flushNow: runner.flushNow,
    resumeAfterHold: runner.resumeAfterHold,
    runHydration,
    runUnifiedTabBaselineUpdate
  })

  // Seed the initial full write from current state when the gate is already open; unchanged catalogs no longer guarantee an incidental wake tick.
  evaluateSessionState(store.getState())
  const unsub = store.subscribe(evaluateSessionState)
  // On downgrade/unfreeze, force a full save so changes made while frozen write back to runtime:* (S6).
  const unsubUnfrozen = onPureClientPartitionUnfrozen((environmentId) => {
    onPureClientUnfrozen?.(environmentId)
    if (hydrating || !shouldPersistWorkspaceSession(store.getState())) {
      return
    }
    for (const field of SESSION_RELEVANT_FIELDS) {
      runner.markPending(field, 'whole')
    }
    runner.carryDeferredFields()
    runner.armFlushTimer()
  })

  return () => {
    unsubUnfrozen()
    runner.dispose()
    unsub()
  }
}
