import type { AppState } from '../../../store/types'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isLayoutCacheOracleError } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { shouldPersistWorkspaceSession, type SessionRelevantField } from './workspace-session'
import { buildWorkspaceSessionPatch } from './workspace-session-patch'
import {
  buildWorkspaceSessionKeyedWrite,
  type WorkspaceSessionKeyedWrite
} from './workspace-session-keyed-write'
import {
  mergePendingSessionFieldScope,
  type SessionFieldChangeScope
} from './session-write-tab-changes'
import type { SessionWriteOutcome } from './desktop-relay-write-plan'
import { createUnifiedTabSessionCache } from './workspace-session-unified-tabs'

export type WorkspaceSessionWrite = {
  patch: WorkspaceSessionPatch
  fields: readonly SessionRelevantField[]
}

export type PersistOutcome = Promise<void | SessionWriteOutcome>
export type PersistResult = void | PersistOutcome

export type SessionWriteFlushRunnerDeps = {
  readonly store: { getState: () => AppState }
  readonly persist: (payload: WorkspaceSessionWrite) => PersistResult
  readonly persistKeyed?: (
    fields: SessionRelevantField[],
    build: () => WorkspaceSessionKeyedWrite | null
  ) => PersistOutcome | null
  readonly onPersistError?: (error: unknown) => void
  /** Fields main was sent but did not keep, as an unsaved text whose tab it did not hold yet. */
  readonly unkeptFields?: () => readonly SessionRelevantField[]
  readonly isWriteHeld?: () => boolean
  readonly waitForWriteHold?: () => Promise<void>
  readonly debounceMs: number
  readonly evaluateState: (state: AppState) => void
}

/** Debounced flush queue with write-hold support for `createSessionWriteSubscriber`. */
export function createSessionWriteFlushRunner(deps: SessionWriteFlushRunnerDeps) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let writing = false
  let lastWriteFailed = false
  let inFlightWrite: Promise<void> = Promise.resolve()
  const pendingChangedFields = new Map<SessionRelevantField, SessionFieldChangeScope | 'whole'>()
  const deferredFields = new Set<SessionRelevantField>()
  const skippedFields = new Set<SessionRelevantField>()
  const unifiedTabSessionCache = createUnifiedTabSessionCache()

  const markPending = (
    field: SessionRelevantField,
    scope: SessionFieldChangeScope | 'whole'
  ): void => mergePendingSessionFieldScope(pendingChangedFields, field, scope)

  const armFlushTimer = (): void => {
    if (disposed || writing || deps.isWriteHeld?.()) {
      return
    }
    if (timer !== null) {
      clearTimeout(timer)
    }
    timer = setTimeout(flushPendingWrite, deps.debounceMs)
  }

  const persistChangedKeys = (
    fresh: AppState,
    changed: ReadonlyMap<SessionRelevantField, SessionFieldChangeScope | 'whole'>
  ): PersistOutcome | null => {
    if (!deps.persistKeyed) {
      return null
    }
    const scopes = new Map<SessionRelevantField, SessionFieldChangeScope>()
    for (const [field, scope] of changed) {
      if (scope === 'whole') {
        return null
      }
      scopes.set(field, scope)
    }
    try {
      return deps.persistKeyed([...scopes.keys()], () =>
        buildWorkspaceSessionKeyedWrite(fresh, scopes, unifiedTabSessionCache)
      )
    } catch (error) {
      if (
        (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
        isLayoutCacheOracleError(error)
      ) {
        throw error
      }
      // The whole path rebuilds every key, so a keyed failure costs only this write's speed.
      deps.onPersistError?.(error)
      return null
    }
  }

  const persistWhole = (
    fresh: AppState,
    fields: readonly SessionRelevantField[]
  ): PersistResult | null => {
    const patch = buildWorkspaceSessionPatch(fresh, fields, unifiedTabSessionCache)
    return Object.keys(patch).length === 0 ? null : deps.persist({ patch, fields })
  }

  const flushPendingWrite = (): void => {
    timer = null
    if (disposed || writing || deps.isWriteHeld?.() || pendingChangedFields.size === 0) {
      return
    }
    // Build from live getState, not the scheduled snapshot; future payload inputs outside the timer-gated fields must not silently persist stale values.
    const fresh = deps.store.getState()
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
      { pendingFields = [], isSkipped = false }: SessionWriteOutcome = {}
    ): void => {
      writing = false
      lastWriteFailed = failed
      if (disposed) {
        return
      }
      for (const field of pendingFields) {
        deferredFields.add(field)
      }
      for (const field of failed ? [] : fields) {
        skippedFields[isSkipped ? 'add' : 'delete'](field)
      }
      if (failed) {
        for (const field of fields) {
          markPending(field, 'whole')
        }
        // A rejection waits for the next store wake, not a retry loop.
        deps.onPersistError?.(error)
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
          (outcome) => settle(false, undefined, outcome ?? undefined),
          (error: unknown) => settle(true, error)
        )
      } else {
        settle(false)
      }
    } catch (error) {
      settle(true, error)
    }
  }

  /** False when main did not store the changes; the next flush sends them again. */
  const flush = async (): Promise<boolean> => {
    if (disposed) {
      return false
    }
    if (deps.waitForWriteHold) {
      await deps.waitForWriteHold()
    }
    if (disposed) {
      return false
    }
    deps.evaluateState(deps.store.getState())
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (writing) {
      await inFlightWrite
    }
    if (disposed) {
      return false
    }
    for (const field of [...skippedFields, ...(deps.unkeptFields?.() ?? [])]) {
      markPending(field, 'whole')
    }
    if (pendingChangedFields.size === 0) {
      // A start that could not load the session marks nothing pending, and saves nothing.
      return shouldPersistWorkspaceSession(deps.store.getState())
    }
    flushPendingWrite()
    if (writing) {
      await inFlightWrite
      return !lastWriteFailed && skippedFields.size === 0
    }
    return pendingChangedFields.size === 0
  }

  return {
    isDisposed: () => disposed,
    hasPending: () => pendingChangedFields.size > 0,
    hasTimer: () => timer !== null,
    markPending,
    carryDeferredFields: () => {
      for (const field of deferredFields) {
        markPending(field, 'whole')
      }
      deferredFields.clear()
    },
    armFlushTimer,
    resumeAfterHold: () => {
      if (!disposed && !deps.isWriteHeld?.() && pendingChangedFields.size > 0) {
        armFlushTimer()
      }
    },
    /** Once per call: a text main never keeps must not be sent over and over. */
    resendUnkept: async () => {
      if (writing) {
        await inFlightWrite
      }
      if (deps.unkeptFields?.().length) {
        await flush()
      }
    },
    flushNow: async () => {
      await flush()
    },
    flushNowOrThrow: async () => {
      if (!(await flush())) {
        throw new Error('The session was not saved')
      }
    },
    dispose: () => {
      disposed = true
      if (timer !== null) {
        clearTimeout(timer)
      }
      pendingChangedFields.clear()
    }
  }
}
