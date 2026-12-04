import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { DISPATCH_DOUBT_HOST_RESTARTED } from '../../agent-session-journal/projection/journal-dispatch-doubt-reasons'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { DeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'

/** Tracks one post-replay reconciliation per session so teardown/close cancels without racing DB close. */
export class StructuredAgentSessionKeptReplayReconciles {
  private readonly controllers = new Map<string, AbortController>()
  private disposed = false

  begin(sessionId: string): { signal: AbortSignal; finish: () => void } | null {
    if (this.disposed) {
      return null
    }
    this.cancel(sessionId)
    const controller = new AbortController()
    this.controllers.set(sessionId, controller)
    return {
      signal: controller.signal,
      finish: () => {
        if (this.controllers.get(sessionId) === controller) {
          this.controllers.delete(sessionId)
        }
      }
    }
  }

  cancel(sessionId: string): void {
    const controller = this.controllers.get(sessionId)
    if (!controller) {
      return
    }
    this.controllers.delete(sessionId)
    controller.abort()
  }

  dispose(): void {
    this.disposed = true
    for (const controller of this.controllers.values()) {
      controller.abort()
    }
    this.controllers.clear()
  }
}

/** After a reattached kept child's replay drains, settle any unconfirmed pre-open sends to `unknown`. */
export function reconcileKeptReplaySubmissions(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  child: StructuredAgentSessionProviderChild,
  eventSink: DeferredStructuredAgentSessionEventSink
): void {
  const handle = context.runtimeState.keptReplayReconciles?.begin(sessionId)
  if (!handle) {
    return
  }
  const { signal, finish } = handle
  const readiness =
    child.phase === 'starting'
      ? context.runtimeState.startupAttempts.readiness(sessionId, child)
      : null
  if (child.phase === 'starting' && !readiness) {
    finish()
    return
  }
  const task = (async () => {
    try {
      if (readiness) {
        const state = await waitForPromiseWithSignal(readiness.wait(), signal)
        if (signal.aborted || state !== 'ready') {
          return
        }
      }
      const settle = context.deps.adapter.awaitKeptReplaySettled?.(sessionId, signal)
      if (settle) {
        const settled = await waitForPromiseWithSignal(settle, signal)
        if (signal.aborted || !settled) {
          return
        }
      }
      const barrier = await waitForPromiseWithSignal(eventSink.drained(), signal)
      if (signal.aborted || !barrier.ok) {
        return
      }
      await context.serialize(sessionId, async () => {
        if (signal.aborted || context.deps.journalDatabase.isClosed) {
          return
        }
        const session = context.sessions.get(sessionId)
        if (
          !session ||
          session.child !== child ||
          child.phase !== 'ready' ||
          child.close ||
          session.journal.isClosed
        ) {
          return
        }
        const held = context.deps.adapter.heldSends?.(sessionId) ?? new Set<string>()
        const commit = await session.journal.write(
          {
            kind: 'pending-unknown',
            fence: child.fence,
            beforeOpen: true,
            except: [...held],
            reason: DISPATCH_DOUBT_HOST_RESTARTED
          },
          () => ({ facts: { openedThrough: session.journal.openingCursor() } })
        )
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pending-unknown returns settled clientMessageIds or a serialized failure.
        const result = commit.value as JournalWriterSettled<string[]>
        if ('failure' in result) {
          throw restoreJournalSqlFailure(result.failure)
        }
        if (result.value.length > 0) {
          context.publishStatus?.(sessionId)
        }
      })
    } catch (error) {
      if (!signal.aborted && !context.deps.journalDatabase.isClosed) {
        context.deps.logger.warn('reconciling kept-agent replay submissions failed', {
          scope: 'kept-replay-reconcile',
          sessionId,
          error
        })
      }
    } finally {
      finish()
    }
  })()
  void context.tasks.trackAttach(task)
}
