// First-hand writer death evidence ends the child record in finally. Attempt/report every bookkeeping step;
// expected changes presentation, never whether the dead child remains recorded.

import {
  providerRelayHandedOffAtQuit,
  takeProviderRelayHandedBack
} from '../../../provider-relay/app-provider-relays'
import type { SubmissionRejectionFact } from '#shared/agent-session/failures/agent-session-failure'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { isUnansweredHandedOverSubmission } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import type { StructuredAgentSessionEndedEvent } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import { recordProviderChildEnd } from '../host/structured-agent-session-provider-child'
import {
  releaseExitedStructuredAgentSessionOwner,
  upgradeStoredStructuredAgentSessionOwnerExitEvidence
} from '../host/structured-agent-session-lease-release'
import {
  settleStructuredAgentSessionLeftovers,
  type StructuredAgentSessionExitSettlement
} from './structured-agent-session-leftover-settlement'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import {
  structuredAgentSessionChildExitSettlement,
  unfinishedWorkAtChildExit
} from './structured-agent-session-child-exit-settlement'
import type { StructuredAgentSessionChildExit } from './structured-agent-session-child-exit-record'
import { structuredAgentSessionEndedEventExit } from './structured-agent-session-child-exit-record'
import {
  structuredAgentSessionChildExitVerdict,
  type StructuredAgentSessionChildExitVerdict
} from './structured-agent-session-child-exit-verdict'
import { logExitFailure, logProviderChildExit } from './structured-agent-session-provider-exit-log'
import type {
  StructuredAgentSessionChildExitContext,
  StructuredAgentSessionChildExitSession
} from './structured-agent-session-child-exit-context'

export type {
  StructuredAgentSessionChildExitContext,
  StructuredAgentSessionGenerationEnded
} from './structured-agent-session-child-exit-context'

export function settleStructuredAgentSessionChildExit<
  TSession extends StructuredAgentSessionChildExitSession
>(
  context: StructuredAgentSessionChildExitContext<TSession>,
  event: StructuredAgentSessionEndedEvent
): Promise<void> {
  return context.serialize(event.sessionId, async () => {
    const child = context.sessions.get(event.sessionId)?.child
    // Startup publication must apply exits received before child indexing.
    if (!child && context.startFlights?.deferExit(event)) {
      return
    }
    if (!child || child.fence !== event.fence || child.generation !== event.acquisitionGeneration) {
      await upgradeStoredStructuredAgentSessionOwnerExitEvidence(
        context.store,
        event,
        context.now()
      )
      return
    }
    await endExitedStructuredAgentSessionChildUnderSerialize(
      context,
      event.sessionId,
      child,
      structuredAgentSessionEndedEventExit(event)
    )
  })
}

export async function endExitedStructuredAgentSessionChildUnderSerialize<
  TSession extends StructuredAgentSessionChildExitSession
>(
  context: StructuredAgentSessionChildExitContext<TSession>,
  sessionId: string,
  child: StructuredAgentSessionProviderChild,
  exit: StructuredAgentSessionChildExit
): Promise<void> {
  const session = context.sessions.get(sessionId)
  if (!session || session.child !== child) {
    return
  }
  const verdict = structuredAgentSessionChildExitVerdict(
    child,
    exit,
    providerRelayHandedOffAtQuit(sessionId)
  )
  const { close, expected, duringStartup, failure } = verdict
  // Use the first death observation when settling the running turn.
  const observation = child.exitObservation?.()
  const observedAt = observation?.observedAt ?? exit.observedAt ?? context.now()
  // A starting child's exit cancels nothing: the start's owner gives its outcome from the adapter's answer.
  const abortedBoundHandover =
    !duringStartup && !expected && abortBoundHandover(context, sessionId, session.journal, failure)
  // Publish death before drain/settlement so no frame shows working or answerable prompts; keep the sink to drain tail.
  recordProviderChildEnd(session, endedChildRecord(child, exit, verdict, observedAt))
  logProviderChildExit(context.logger, sessionId, child, { expected, failure, exit, duringStartup })
  context.generationEnded(sessionId)

  const record = context.store.getRecord(sessionId)
  // A kept agent handed back to the daemon unopened runs on: nothing of it ended or is settled.
  if (!record || record.lease.handoffStage !== null || takeProviderRelayHandedBack(sessionId)) {
    removeEndedChild(context, sessionId, session, child, verdict.startupEnd)
    await wakeQueuedDelivery(context, sessionId, session.journal)
    return
  }
  if (!duringStartup && verdict.disconnected) {
    context.providerDisconnected?.(sessionId)
  }
  let settlement: StructuredAgentSessionExitSettlement | null = null
  try {
    // Drain the child’s tail before deriving dead-generation settlement.
    try {
      const barrier = await context.flushLifecycle(sessionId)
      if (!barrier.ok) {
        logExitFailure(context, sessionId, 'exit-lifecycle-barrier', barrier.error)
      }
    } catch (error) {
      logExitFailure(context, sessionId, 'exit-lifecycle-barrier', error)
    }
    // After a Stop, late dispatch says which sends never ran.
    const takeBackContext =
      duringStartup || verdict.disconnected ? context.unrunContext?.(sessionId) : undefined
    if (takeBackContext) {
      const { submissions } = await session.journal.reads.input({ kind: 'recoverable-submissions' })
      const unacknowledged = submissions
        .filter(isUnansweredHandedOverSubmission)
        .map((send) => send.clientMessageId)
      if (unacknowledged.length > 0) {
        // Waits its turn behind this exit, so it is not awaited here.
        void takeBackContext(unacknowledged).catch((error: unknown) =>
          logExitFailure(context, sessionId, 'exit-unrun-context', error)
        )
      }
    }
    if (verdict.unrunSends.kind === 'hold' && context.holdUnrunSends) {
      await context
        .holdUnrunSends(sessionId, child.fence, verdict.unrunSends.cause)
        .catch((error: unknown) => logExitFailure(context, sessionId, 'exit-unrun-hold', error))
    }
    const unfinishedWork = unfinishedWorkAtChildExit(
      session.journal,
      await session.journal.reads.generation()
    )
    // Fold Stop before fallback turn-end classification.
    await close?.recorded
    const after = await session.journal.reads.generation({
      itemIds: unfinishedWork.items.map((item) => item.itemId),
      exitScope: { completedAt: observedAt, ownerFence: child.fence }
    })
    settlement = structuredAgentSessionChildExitSettlement({
      context,
      sessionId,
      journal: session.journal,
      record,
      child,
      exit,
      verdict,
      observedAt,
      // Read only now: the adapter can still name held sends while its tail drains.
      heldSends: observation?.heldSends ?? exit.heldSends,
      abortedBoundHandover,
      unfinishedWork,
      after
    })
  } finally {
    // Settle at the child’s own fence, then release on proven root exit even if writes fail; next open retries recovery.
    let settledCleanly = false
    if (settlement) {
      const settled = await settleStructuredAgentSessionLeftovers({
        store: context.store,
        sessionId,
        journal: session.journal,
        exit: settlement,
        ended: { fence: child.fence, rootGone: true }
      })
      if (!settled.ok) {
        logExitFailure(context, sessionId, 'exit-settlement', settled.error)
      } else {
        settledCleanly = settled.planned === 0
      }
    }
    const released = await releaseExitedStructuredAgentSessionOwner(
      context,
      sessionId,
      child.fence,
      { ...exit, expected, failure, ...(verdict.outcomeLost ? { outcomeLost: true } : {}) },
      observedAt,
      duringStartup ? undefined : session.journal,
      verdict.evictedAtRest && settledCleanly
    )
    removeEndedChild(context, sessionId, session, child, verdict.startupEnd)
    if (released && session.child === null && context.onChildEnded) {
      await context
        .onChildEnded(sessionId)
        .catch((error: unknown) =>
          logExitFailure(context, sessionId, 'exit-chat-file-strip', error)
        )
    }
    // Unexpected death rebaselines fences; requested close preserves outstanding Stop replies.
    // Always publish generation end and wake delivery, even when cleanup writes failed.
    context.generationEnded(sessionId, { restate: released && !expected, settled: true })
    await wakeQueuedDelivery(context, sessionId, session.journal)
  }
}

/** Aborts the send being handed to the dead agent; true when that send had been admitted. */
function abortBoundHandover(
  context: Pick<StructuredAgentSessionChildExitContext, 'abortBound'>,
  sessionId: string,
  journal: StructuredAgentSessionChildExitSession['journal'],
  failure: SubmissionRejectionFact | undefined
): boolean {
  return (
    context.abortBound?.(sessionId, failure) === true &&
    [...structuredAgentSessionHandingOver(journal).values()].some(
      (entry) => entry.input !== undefined && entry.input.unadmitted !== true
    )
  )
}

function endedChildRecord(
  child: StructuredAgentSessionProviderChild,
  exit: StructuredAgentSessionChildExit,
  verdict: StructuredAgentSessionChildExitVerdict,
  observedAt: number
): Parameters<typeof recordProviderChildEnd>[1] {
  const { close, expected, reportedFailure } = verdict
  return {
    generation: child.generation,
    fence: child.fence,
    cause: expected ? (close?.cause ?? 'evict') : 'exit',
    reason: expected ? (close?.reason ?? null) : exit.reason,
    ...(reportedFailure ? { failure: reportedFailure } : {}),
    duringStartup: verdict.duringStartup,
    ...(exit.endedBeforeAcquire ? { endedBeforeAcquire: true } : {}),
    rootGone: true,
    observedAt,
    ...(exit.deathEvidenceKind ? { deathEvidenceKind: exit.deathEvidenceKind } : {}),
    ...(verdict.outcomeLost ? { outcomeLost: true } : {}),
    ...(expected && close ? { endedAt: close.requestedAt } : {})
  }
}

function removeEndedChild(
  context: Pick<StructuredAgentSessionChildExitContext, 'startupAttempts' | 'publishStatus'>,
  sessionId: string,
  session: StructuredAgentSessionChildExitSession,
  child: StructuredAgentSessionProviderChild,
  startupEnd: StructuredAgentSessionChildExitVerdict['startupEnd']
): void {
  context.startupAttempts?.childEnded(sessionId, child, startupEnd)
  if (session.child === child) {
    session.child = null
    session.workChanged?.()
  }
  context.publishStatus?.(sessionId)
}

async function wakeQueuedDelivery(
  context: Pick<StructuredAgentSessionChildExitContext, 'wakeDelivery'>,
  sessionId: string,
  journal: StructuredAgentSessionChildExitSession['journal']
): Promise<void> {
  const { submissions } = await journal.reads.input({ kind: 'recoverable-submissions' })
  if (submissions.some(isQueuedAgentJournalSubmission)) {
    context.wakeDelivery?.(sessionId)
  }
}
