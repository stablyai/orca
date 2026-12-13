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
import { createUnifiedTabSessionCache } from './workspace-session-unified-tabs'

export type WorkspaceSessionWrite = {
  patch: WorkspaceSessionPatch
  fields: readonly SessionRelevantField[]
}

export type PersistOutcome = Promise<void | { pendingFields?: readonly SessionRelevantField[] }>
export type PersistResult = void | PersistOutcome

export type SessionWriteFlushRunnerDeps = {
  readonly store: { getState: () => AppState }
  readonly persist: (payload: WorkspaceSessionWrite) => PersistResult
  readonly persistKeyed?: (
    fields: SessionRelevantField[],
    build: () => WorkspaceSessionKeyedWrite | null
  ) => PersistOutcome | null
  readonly onPersistError?: (error: unknown) => void
  readonly isWriteHeld?: () => boolean
  readonly waitForWriteHold?: () => Promise<void>
  readonly debounceMs: number
  /** Quiet window after recent pane/layout interaction before an unsent debounced write flushes. */
  readonly interactionQuietMs?: number
  /** Upper bound from the first dirty change so deferral cannot starve persistence. */
  readonly maxWaitMs?: number
  readonly getLastInteractionAt?: () => number | null
  readonly now?: () => number
  readonly evaluateState: (state: AppState) => void
}

/** Debounced flush queue with write-hold support for `createSessionWriteSubscriber`. */
export function createSessionWriteFlushRunner(deps: SessionWriteFlushRunnerDeps) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false
  let writing = false
  let firstPendingAt: number | null = null
  let inFlightWrite: Promise<void> = Promise.resolve()
  const pendingChangedFields = new Map<SessionRelevantField, SessionFieldChangeScope | 'whole'>()
  const deferredFields = new Set<SessionRelevantField>()
  const unifiedTabSessionCache = createUnifiedTabSessionCache()
  const now = deps.now ?? Date.now

  const markPending = (
    field: SessionRelevantField,
    scope: SessionFieldChangeScope | 'whole'
  ): void => {
    if (pendingChangedFields.size === 0 && firstPendingAt === null) {
      firstPendingAt = now()
    }
    mergePendingSessionFieldScope(pendingChangedFields, field, scope)
  }

  const readRecentInteractionAt = (nowMs: number): number | null => {
    const quietMs = deps.interactionQuietMs ?? 0
    if (quietMs <= 0) {
      return null
    }
    const at = deps.getLastInteractionAt?.() ?? null
    // Ignore future timestamps if a test clock moved backwards.
    return at !== null && at <= nowMs ? at : null
  }

  const computeFlushDelay = (nowMs: number): number => {
    const baseTarget = nowMs + deps.debounceMs
    const lastInteractionAt = readRecentInteractionAt(nowMs)
    const quietTarget =
      lastInteractionAt !== null ? lastInteractionAt + (deps.interactionQuietMs ?? 0) : baseTarget
    const desiredTarget = Math.max(baseTarget, quietTarget)
    const boundedTarget =
      deps.maxWaitMs !== undefined && firstPendingAt !== null
        ? Math.min(desiredTarget, firstPendingAt + deps.maxWaitMs)
        : desiredTarget
    return Math.max(0, boundedTarget - nowMs)
  }

  const computeInteractionDeferralMs = (nowMs: number): number => {
    const lastInteractionAt = readRecentInteractionAt(nowMs)
    if (lastInteractionAt === null) {
      return 0
    }
    const quietRemaining = lastInteractionAt + (deps.interactionQuietMs ?? 0) - nowMs
    if (quietRemaining <= 0) {
      return 0
    }
    if (deps.maxWaitMs !== undefined && firstPendingAt !== null) {
      return Math.max(0, Math.min(quietRemaining, firstPendingAt + deps.maxWaitMs - nowMs))
    }
    return quietRemaining
  }

  const armFlushTimer = (): void => {
    if (disposed || writing || deps.isWriteHeld?.()) {
      return
    }
    if (timer !== null) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => flushPendingWrite(false), computeFlushDelay(now()))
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

  const flushPendingWrite = (bypassInteractionDeferral = false): void => {
    timer = null
    if (disposed || writing || deps.isWriteHeld?.() || pendingChangedFields.size === 0) {
      return
    }
    if (!bypassInteractionDeferral) {
      const deferMs = computeInteractionDeferralMs(now())
      if (deferMs > 0) {
        timer = setTimeout(() => flushPendingWrite(false), deferMs)
        return
      }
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
    firstPendingAt = null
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
    flushNow: async () => {
      if (disposed) {
        return
      }
      if (deps.waitForWriteHold) {
        await deps.waitForWriteHold()
      }
      if (disposed) {
        return
      }
      deps.evaluateState(deps.store.getState())
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (writing) {
        await inFlightWrite
      }
      if (!disposed && pendingChangedFields.size > 0) {
        flushPendingWrite(true)
        if (writing) {
          await inFlightWrite
        }
      }
    },
    dispose: () => {
      disposed = true
      if (timer !== null) {
        clearTimeout(timer)
      }
      pendingChangedFields.clear()
      firstPendingAt = null
    }
  }
}
