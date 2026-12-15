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
import { attached } from '../../../provider-relay/provider-relay-attached-agents'

/** After a reattached kept child's replay drains, settle any unconfirmed pre-open sends to `unknown`. */
export function reconcileKeptReplaySubmissions(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  child: StructuredAgentSessionProviderChild,
  eventSink: DeferredStructuredAgentSessionEventSink
): void {
  const { signal, finish, cancel } = context.runtimeState.acquireAborts.beginReplay(sessionId)
  // Dedicated Claude, Pi, ACP and Codex use the same reader. Pooled Codex rebuilds on resume.
  const relay = attached.get(sessionId)
  const through = relay?.attachResult?.replayThroughSeq
  const readiness =
    child.phase === 'starting'
      ? context.runtimeState.startupAttempts.readiness(sessionId, child)
      : null
  if (child.phase === 'starting' && !readiness) {
    finish()
    return
  }
  const unlisten = eventSink.sink.onRootExit?.(cancel)
  const task = (async () => {
    try {
      if (readiness) {
        const state = await waitForPromiseWithSignal(readiness.wait(), signal)
        if (signal.aborted || state !== 'ready') {
          return
        }
      }
      if (relay && (through === undefined || !(await relay.replayTaken(through, signal)))) {
        return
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
          child.outcomeLost ||
          child.exitObservation?.().observedAt !== undefined ||
          attached.get(sessionId) !== relay ||
          relay?.handedOff ||
          relay?.exited ||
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
          context.publishStatus(sessionId)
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
      unlisten?.()
      finish()
    }
  })()
  void context.tasks.trackAttach(task)
}
