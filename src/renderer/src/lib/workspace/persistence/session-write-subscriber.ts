import type { AppState } from '../../../store/types'
import { SESSION_RELEVANT_FIELDS, shouldPersistWorkspaceSession } from './workspace-session'
import {
  resolveSessionFieldChangeScope,
  type SessionWriteBaseline
} from './session-write-tab-changes'
import {
  createSessionWriteBaselineReader,
  hasStoredSessionFieldChange
} from './session-write-baseline'
import {
  createSessionWriteFlushRunner,
  type SessionWriteFlushRunnerDeps,
  type WorkspaceSessionWrite
} from './session-write-flush-runner'
import { isFrozenPureClientOnlyFieldChange } from './pure-client-frozen-field-skip'
import { onPureClientPartitionUnfrozen } from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { verifyUnifiedTabBaselineUpdateOracle } from './unified-tab-baseline-oracle'

export type { WorkspaceSessionWrite }

export type SessionWriteSubscriberDeps = Omit<
  SessionWriteFlushRunnerDeps,
  'store' | 'debounceMs' | 'evaluateState' | 'unkeptFields'
> & {
  store: {
    subscribe: (listener: (state: AppState) => void) => () => void
    getState: () => AppState
  }
  /** Main dropped an unsaved text it was sent. */
  hasUnkeptDrafts?: () => boolean
  onPureClientUnfrozen?: (environmentId: string) => void
  onReady?: (controls: {
    flushNow: () => Promise<void>
    flushNowOrThrow: () => Promise<void>
    resendUnkept: () => Promise<void>
    resumeAfterHold: () => void
    runHydration: (apply: () => void) => void
    runUnifiedTabBaselineUpdate: (apply: () => void) => void
  }) => void
  debounceMs?: number
}

// Expose the real subscriber for mutation-gate tests; unrelated status/usage/title ticks can otherwise silently breach timer budgets.
export function createSessionWriteSubscriber({
  store,
  persist,
  persistKeyed,
  onPersistError,
  hasUnkeptDrafts,
  onPureClientUnfrozen,
  onReady,
  isWriteHeld,
  waitForWriteHold,
  debounceMs = 150
}: SessionWriteSubscriberDeps): () => void {
  let hydrating = false
  const baselineReader = createSessionWriteBaselineReader()
  /** Null until the first save, which writes every field. */
  let baseline: SessionWriteBaseline | null = null

  /** Unrelated updates may wake a deferred write but must never reset an armed debounce. */
  const wakeDeferredWrite = (): void => {
    if (runner.hasPending() && !runner.hasTimer()) {
      runner.armFlushTimer()
    }
  }

  const evaluateSessionState = (state: AppState): void => {
    if (hydrating || !shouldPersistWorkspaceSession(state)) {
      return
    }
    const previous = baseline
    // Every store write lands here and most touch no session field, so compare identities first.
    if (previous && !hasStoredSessionFieldChange(previous, state)) {
      wakeDeferredWrite()
      return
    }
    const next = baselineReader.read(state, previous)
    const changedFields = SESSION_RELEVANT_FIELDS.filter(
      (field) =>
        !previous ||
        (previous.saved[field] !== next.saved[field] &&
          !isFrozenPureClientOnlyFieldChange({
            field,
            prevFields: previous.saved,
            nextFields: next.saved,
            prevTabsSource: previous.stored.tabsByWorktree,
            tabsSource: next.stored.tabsByWorktree,
            prevUnifiedTabsSource: previous.stored.unifiedTabsByWorktree,
            unifiedTabsSource: next.stored.unifiedTabsByWorktree,
            state
          }))
    )
    for (const field of changedFields) {
      runner.markPending(
        field,
        resolveSessionFieldChangeScope({
          field,
          persistKeyed: Boolean(persistKeyed),
          previous,
          next
        })
      )
    }
    // Also when nothing needs saving: the next comparison starts from the identities seen here.
    baseline = next
    if (changedFields.length === 0) {
      wakeDeferredWrite()
      return
    }
    runner.carryDeferredFields()
    runner.armFlushTimer()
  }

  const runner = createSessionWriteFlushRunner({
    store,
    persist,
    persistKeyed,
    onPersistError,
    unkeptFields: () => (hasUnkeptDrafts?.() ? ['openFiles'] : []),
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
        baseline = baselineReader.read(store.getState(), baseline)
      }
    } finally {
      hydrating = false
    }
  }

  const runUnifiedTabBaselineUpdate = (apply: () => void): void => {
    const beforeTabs = store.getState().unifiedTabsByWorktree
    const canAdvance = !runner.isDisposed() && beforeTabs === baseline?.stored.unifiedTabsByWorktree
    hydrating = true
    try {
      apply()
      if (canAdvance && !runner.isDisposed() && baseline) {
        const { unifiedTabsByWorktree } = store.getState()
        if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
          verifyUnifiedTabBaselineUpdateOracle(beforeTabs, unifiedTabsByWorktree)
        }
        baseline = {
          stored: { ...baseline.stored, unifiedTabsByWorktree },
          saved: {
            ...baseline.saved,
            unifiedTabsByWorktree: baselineReader.projectUnifiedTabs(unifiedTabsByWorktree)
          }
        }
      }
    } finally {
      hydrating = false
    }
  }

  onReady?.({
    flushNow: runner.flushNow,
    flushNowOrThrow: runner.flushNowOrThrow,
    resendUnkept: runner.resendUnkept,
    resumeAfterHold: runner.resumeAfterHold,
    runHydration,
    runUnifiedTabBaselineUpdate
  })

  // Seed the initial full write from current state when the gate is already open; unchanged catalogs no longer guarantee an incidental wake tick.
  evaluateSessionState(store.getState())
  const unsub = store.subscribe(evaluateSessionState)
  // On downgrade/unfreeze, force a full save so changes made while frozen write back to runtime:*.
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
