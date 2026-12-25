// First-hand writer death evidence ends the child record in finally. Attempt/report every bookkeeping step;
// expected changes presentation, never whether the dead child remains recorded.

import {
  providerRelayHandedOffAtQuit,
  takeProviderRelayHandedBack
} from '../../../provider-relay/app-provider-relays'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { PROVIDER_EXIT_ROW_PREFIX } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { isUnansweredHandedOverSubmission } from '../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import type { StructuredAgentSessionEndedEvent } from '../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'
import { recordProviderChildEnd } from '../host/structured-agent-session-provider-child'
import {
  releaseExitedStructuredAgentSessionOwner,
  upgradeStoredStructuredAgentSessionOwnerExitEvidence
} from '../host/structured-agent-session-lease-release'
import * as leftovers from './structured-agent-session-leftover-settlement'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import {
  captureUnfinishedStructuredAgentSessionWork,
  unfinishedStructuredAgentSessionWorkWasInterrupted
} from './structured-agent-session-unfinished-work'
import type { StructuredAgentSessionChildExit } from './structured-agent-session-child-exit-record'
import { structuredAgentSessionEndedEventExit } from './structured-agent-session-child-exit-record'
import { isFailedClose, provenEndFailure } from './structured-agent-session-ended-child-failure'
import { logExitFailure, logProviderChildExit } from './structured-agent-session-provider-exit-log'
import type {
  StructuredAgentSessionChildExitContext,
  StructuredAgentSessionChildExitSession
} from './structured-agent-session-child-exit-context'

export type {
  StructuredAgentSessionChildExitContext,
  StructuredAgentSessionChildExitSession,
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
  const close = child.close
  const failedClose = isFailedClose(close)
  const stoppedPlugin = exit.failure?.kind === 'pluginInputRequired' && close?.cause === 'user-stop'
  const expected = (exit.expected || stoppedPlugin) && !failedClose
  const outcomeLost = Boolean(
    exit.outcomeLost || child.outcomeLost || providerRelayHandedOffAtQuit(sessionId)
  )
  const closeFailure = provenEndFailure(close?.failure, outcomeLost)
  const failure = failedClose ? closeFailure : provenEndFailure(exit.failure, outcomeLost)
  // Use the first death observation when settling the running turn.
  const observation = child.exitObservation?.()
  const observedAt = observation?.observedAt ?? exit.observedAt ?? context.now()
  // Host phase classifies startup failure even if adapters omit the flag. A starting child's
  // exit cancels nothing: the start's owner gives its outcome from the adapter's answer.
  const exitedDuringStartup = child.phase === 'starting'
  const abortedBoundHandover =
    !exitedDuringStartup &&
    !expected &&
    context.abortBound?.(sessionId, failure) === true &&
    [...structuredAgentSessionHandingOver(session.journal).values()].some(
      (entry) => entry.input !== undefined && entry.input.unadmitted !== true
    )
  // Personal Stop cancels startup; host Stop fails it; preserve the close initiator.
  const startClose = expected && exitedDuringStartup ? close?.cause : undefined
  const startFailure = expected
    ? startClose === 'host-stop'
      ? (exit.failure ?? close?.failure ?? agentSessionFailureFact('hostStopped'))
      : undefined
    : failure
  // Unanswered startup sends never ran: cancel on Stop, preserve personal text on quit/close, fail host stops.
  const unrunRejection =
    startClose === 'user-stop' ? agentSessionFailureFact('cancelled') : undefined
  const unrunHold =
    expected &&
    exit.startupUnanswered &&
    close?.cause !== 'host-stop' &&
    close?.cause !== 'user-stop' &&
    close?.cause !== 'context-clear'
      ? close?.quit
        ? ('hostRestarted' as const)
        : ('chatClosed' as const)
      : undefined
  // Publish death before drain/settlement so no frame shows working or answerable prompts; keep the sink to drain tail.
  recordProviderChildEnd(session, {
    generation: child.generation,
    fence: child.fence,
    cause: expected ? (close?.cause ?? 'evict') : 'exit',
    reason: expected ? (close?.reason ?? null) : exit.reason,
    ...(startFailure ? { failure: startFailure } : {}),
    duringStartup: exitedDuringStartup,
    ...(exit.endedBeforeAcquire ? { endedBeforeAcquire: true as const } : {}),
    rootGone: true,
    observedAt,
    ...(exit.deathEvidenceKind ? { deathEvidenceKind: exit.deathEvidenceKind } : {}),
    ...(outcomeLost ? { outcomeLost: true as const } : {}),
    ...(expected && close ? { endedAt: close.requestedAt } : {})
  })
  logProviderChildExit(context.logger, sessionId, child, {
    expected,
    failure,
    exit,
    duringStartup: exitedDuringStartup
  })
  context.generationEnded(sessionId)
  const endChild = (): void => {
    context.startupAttempts?.childEnded(sessionId, child, {
      byOrca: expected || !!close,
      ...(closeFailure ? { failure: closeFailure, reason: close?.reason ?? exit.reason } : {})
    })
    if (session.child === child) {
      session.child = null
      session.workChanged?.()
    }
    context.publishStatus?.(sessionId)
  }
  const wakeQueuedDelivery = async (): Promise<void> => {
    if (
      (await session.journal.reads.input({ kind: 'recoverable-submissions' })).submissions.some(
        isQueuedAgentJournalSubmission
      )
    ) {
      context.wakeDelivery?.(sessionId)
    }
  }
  const record = context.store.getRecord(sessionId)
  // A kept agent handed back to the daemon unopened runs on: nothing of it ended or is settled.
  if (!record || record.lease.handoffStage !== null || takeProviderRelayHandedBack(sessionId)) {
    endChild()
    await wakeQueuedDelivery()
    return
  }
  const disconnected = !expected || exit.outcomeLost || child.outcomeLost
  if (!exitedDuringStartup && disconnected) {
    context.providerDisconnected?.(sessionId)
  }
  let settlement: leftovers.StructuredAgentSessionExitSettlement | null = null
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
      exitedDuringStartup || disconnected ? context.unrunContext?.(sessionId) : undefined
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
    if (unrunHold && context.holdUnrunSends) {
      await context
        .holdUnrunSends(sessionId, child.fence, unrunHold)
        .catch((error: unknown) => logExitFailure(context, sessionId, 'exit-unrun-hold', error))
    }
    const before = await session.journal.reads.generation()
    const beforeFences = new Map(before.itemFences)
    const unfinishedWork = captureUnfinishedStructuredAgentSessionWork({
      handoverJournal: session.journal,
      snapshot: () => before,
      submissions: () => before.submissions,
      itemFence: (id) => beforeFences.get(id)
    })
    // Quiet idle starts owe no failure row unless work was handed to them; nothing reached a
    // kept agent that had ended before its acquisition.
    const startFailed =
      exitedDuringStartup &&
      !exit.endedBeforeAcquire &&
      (!expected || (startClose === 'host-stop' && unfinishedWork.hadUnsettledSubmissions))
    // Fold Stop before fallback turn-end classification.
    await close?.recorded
    // Proven exit can refine earlier unverifiable rows.
    const watched = { ownerFence: child.fence, observedAt }
    const after = await session.journal.reads.generation({
      itemIds: unfinishedWork.items.map((item) => item.itemId),
      exitScope: { completedAt: observedAt, ownerFence: child.fence }
    })
    const afterFences = new Map(after.itemFences)
    const afterBodies = new Map(after.items.map((item) => [item.itemId, item.body]))
    const afterSends = new Map(after.submissions.map((send) => [send.clientMessageId, send]))
    settlement = {
      ownerFence: child.fence,
      ...(exit.deathEvidenceKind ? { deathEvidenceKind: exit.deathEvidenceKind } : {}),
      ...(outcomeLost ? { outcomeLost: true as const } : {}),
      settlementId: `${expected ? 'expected-close:' : PROVIDER_EXIT_ROW_PREFIX}${sessionId}:${child.fence}:${child.generation ?? 'unknown'}`,
      pendingSubmissionReason: expected
        ? 'provider_closed_before_acknowledgement'
        : 'provider_exited_before_acknowledgement',
      // Provider-settled turns stand; fallback interruption applies journal Stop classification.
      verdict: { state: 'interrupted', completedAt: expected ? context.now() : observedAt },
      failureTextContext: structuredAgentSessionFailureWordsContext(record, {
        submissions: () => after.submissions,
        itemBody: (id) => afterBodies.get(id) ?? null
      }),
      // Failed starts need explicit wording because no response can carry the reason.
      showUnexpectedExitOutcome:
        startFailed ||
        abortedBoundHandover ||
        (!expected &&
          unfinishedStructuredAgentSessionWorkWasInterrupted(
            unfinishedWork,
            {
              handoverJournal: session.journal,
              snapshot: () => after,
              submissions: () => after.submissions,
              submission: (id) => afterSends.get(id),
              itemFence: (id) => afterFences.get(id)
            },
            observedAt,
            watched,
            observation?.heldSends ?? exit.heldSends
          )),
      ...(startFailure ? { exitFailure: startFailure } : {}),
      ...(startFailed && child.generation
        ? {
            exitedDuringStartup: {
              generation: child.generation,
              owned:
                context.startFlights?.ownsChild(sessionId, child) ||
                context.startupAttempts?.ownsOpen(sessionId, child)
            }
          }
        : {}),
      exit: watched,
      ...(unrunRejection ? { unrunRejection } : {})
    }
  } finally {
    // Settle at the child’s own fence, then release on proven root exit even if writes fail; next open retries recovery.
    let released = false
    let settledCleanly = false
    if (settlement) {
      const settled = await leftovers.settleStructuredAgentSessionLeftovers({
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
    const cleanIdleEvict =
      expected &&
      !exitedDuringStartup &&
      close?.cause === 'evict' &&
      close.resting === true &&
      settledCleanly
    released = await releaseExitedStructuredAgentSessionOwner(
      context,
      sessionId,
      child.fence,
      { ...exit, expected, failure, ...(outcomeLost ? { outcomeLost: true as const } : {}) },
      observedAt,
      exitedDuringStartup ? undefined : session.journal,
      cleanIdleEvict
    )
    endChild()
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
    await wakeQueuedDelivery()
  }
}
