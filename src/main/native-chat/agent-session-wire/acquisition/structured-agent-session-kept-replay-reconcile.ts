import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { DISPATCH_DOUBT_HOST_RESTARTED } from '../../agent-session-journal/projection/journal-dispatch-doubt-reasons'
import {
  restoreJournalSqlFailure,
  type JournalWriterSettled
} from '../../agent-session-journal/journal-sql-failure'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import type { DeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionAcquireAborts } from '../startup/structured-agent-session-acquire-aborts'
import type { StructuredAgentSessionStartupAttempts } from '../startup/structured-agent-session-startup-attempt'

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

/** Couple post-replay reconciliation cancellation to host abort, child-end, and disposal lifecycles. */
export function bindKeptReplayReconcileAborts(state: {
  keptReplayReconciles: StructuredAgentSessionKeptReplayReconciles
  acquireAborts: Pick<StructuredAgentSessionAcquireAborts, 'abort' | 'abortBound' | 'abortAll'>
  startupAttempts: Pick<StructuredAgentSessionStartupAttempts, 'childEnded' | 'dispose'>
}): void {
  const { keptReplayReconciles: reconciles, acquireAborts, startupAttempts } = state
  const abort = acquireAborts.abort.bind(acquireAborts)
  acquireAborts.abort = (sessionId, reason) => {
    reconciles.cancel(sessionId)
    return abort(sessionId, reason)
  }
  const abortBound = acquireAborts.abortBound.bind(acquireAborts)
  acquireAborts.abortBound = (sessionId) => {
    reconciles.cancel(sessionId)
    abortBound(sessionId)
  }
  const abortAll = acquireAborts.abortAll.bind(acquireAborts)
  acquireAborts.abortAll = (reason) => {
    reconciles.dispose()
    abortAll(reason)
  }
  const childEnded = startupAttempts.childEnded.bind(startupAttempts)
  startupAttempts.childEnded = (sessionId, child, ended) => {
    reconciles.cancel(sessionId)
    childEnded(sessionId, child, ended)
  }
  const dispose = startupAttempts.dispose.bind(startupAttempts)
  startupAttempts.dispose = () => {
    reconciles.dispose()
    dispose()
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
      const settled = context.deps.adapter.awaitKeptReplaySettled?.(sessionId, signal)
      if (settled) {
        await waitForPromiseWithSignal(settled, signal)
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
        const adapterHeld = context.deps.adapter.heldSends
          ? context.deps.adapter.heldSends(sessionId)
          : new Set<string>()
        if (adapterHeld === undefined) {
          return
        }
        const held = new Set([
          ...adapterHeld,
          ...structuredAgentSessionHandingOver(session.journal).keys()
        ])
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
