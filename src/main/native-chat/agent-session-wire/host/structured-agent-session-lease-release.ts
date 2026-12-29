import type { StructuredAgentSessionChildExit } from '../termination/structured-agent-session-child-exit-record'
import type { StructuredAgentSessionChildExitContext } from '../termination/structured-agent-session-child-exit'
import { evictStructuredAgentSession } from '../termination/structured-agent-session-eviction'
// Release only this host’s child with observed/proven exit; read-only or TUI ownership
// proves no exit and must never admit a second writer.

import {
  isSurfaceReleasableAgentSessionRecord,
  releaseStoredAgentSessionOwnerAfterSurfaceClose
} from '../../../runtime/agent-session/ownership/agent-session-surface-release-transition'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionEndedEvent } from '../providers/structured-agent-session-adapter'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { QueuePauseReason } from '../../agent-session-journal/queued-messages/queued-message-pause'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  USER_MESSAGE_SOURCE
} from '../../../../shared/agent-session/journal/agent-session-message-source'

export type StructuredAgentSessionLeaseStore = Pick<
  AgentSessionRecordStore,
  'getRecord' | 'updateRecord'
>

function personSend(submission: AgentJournalSubmission): boolean {
  return (
    submission.source?.kind === USER_MESSAGE_SOURCE.kind ||
    (submission.source === undefined && submission.origin === 'client')
  )
}

/** Whether a chat holds only other agents' mail: no pause `blocks`, no card a person queued, and no
 *  pending send `pendingBlocks` (by default, a person's). A read that fails proves nothing, so it holds. */
export async function holdsOnlyAgentMail(
  journal: Pick<AgentSessionJournal, 'queuedMessages' | 'reads'>,
  blocks: (reason: QueuePauseReason, released?: true) => boolean,
  pendingBlocks: (submission: AgentJournalSubmission) => boolean = personSend
): Promise<boolean> {
  return Promise.all([
    journal.queuedMessages.pauses(),
    journal.queuedMessages.list(),
    journal.reads.pendingSubmissions()
  ]).then(
    ([pauses, cards, pending]) =>
      !pauses.some((pause) => blocks(pause.reason, pause.released)) &&
      !cards.some((card) => !orchestrationMailNotice(card.body.from)) &&
      !pending.some(pendingBlocks),
    () => false
  )
}

/** Release the observed child; throw agent_session_checkpoint_stale if ownership changed. */
export async function releaseStoredStructuredAgentSessionOwnerAfterExit(input: {
  store: StructuredAgentSessionLeaseStore
  sessionId: string
  expectedFence: number
  now: number
  deathEvidenceKind?: 'kill-delivered'
  outcomeLost?: true
  exitObservedAt?: number
  exitReason?: string
  unexpectedExitJournal?: AgentSessionJournal
  cleanIdleEvict?: boolean
  failure?: AgentSessionFailureFact
}): Promise<AgentSessionRecord> {
  const record = input.store.getRecord(input.sessionId)
  if (
    !record ||
    record.lease.runtimeFence !== input.expectedFence ||
    !isSurfaceReleasableAgentSessionRecord(record)
  ) {
    throw new Error('agent_session_checkpoint_stale')
  }
  // Check the same failure hold as agent mail admission once, while settling this exit.
  const journal = input.unexpectedExitJournal
  const canResumeByMail =
    !input.cleanIdleEvict &&
    journal &&
    (await journal.queuedMessages.failureHolds().then(
      (held) => !held,
      () => false
    ))
  const evictedIdle =
    input.cleanIdleEvict &&
    journal &&
    (await holdsOnlyAgentMail(journal, (reason) => reason === 'failed'))
  return releaseStoredAgentSessionOwnerAfterSurfaceClose(input.store, {
    sessionId: input.sessionId,
    expectedFence: input.expectedFence,
    now: input.now,
    ...(input.deathEvidenceKind ? { deathEvidenceKind: input.deathEvidenceKind } : {}),
    ...(input.outcomeLost ? { outcomeLost: true } : {}),
    ...(input.exitObservedAt === undefined ? {} : { exitObservedAt: input.exitObservedAt }),
    ...(input.exitReason ? { exitReason: input.exitReason } : {}),
    ...(canResumeByMail ? { resumeByMail: true } : {}),
    ...(evictedIdle ? { evictedIdle: true } : {}),
    ...(input.failure?.kind === 'hostDiskFull' ? { hostDiskFull: true } : {})
  })
}

/** A late exit can refine only the same released writer's termination evidence. */
export async function upgradeStoredStructuredAgentSessionOwnerExitEvidence(
  store: StructuredAgentSessionLeaseStore,
  event: StructuredAgentSessionEndedEvent,
  now: number
): Promise<void> {
  const record = store.getRecord(event.sessionId)
  if (
    !event.deathEvidenceKind &&
    !event.outcomeLost &&
    record?.lease.claimStatus === 'released' &&
    record.lease.deathEvidence?.kind === 'kill-delivered' &&
    record.lease.deathEvidence.ownerFence === event.fence
  ) {
    await store.updateRecord(event.sessionId, {
      kind: 'exit-observed',
      fence: event.fence,
      observedAt: event.observedAt ?? now
    })
  }
}

/** Release proven ownership and its sink before publishing the child as gone. */
export async function releaseExitedStructuredAgentSessionOwner(
  context: Pick<StructuredAgentSessionChildExitContext, 'store' | 'now' | 'route' | 'logger'>,
  sessionId: string,
  fence: number,
  exit: StructuredAgentSessionChildExit,
  observedAt: number,
  resumableJournal?: AgentSessionJournal,
  cleanIdleEvict = false
): Promise<boolean> {
  let released = false
  try {
    await releaseStoredStructuredAgentSessionOwnerAfterExit({
      store: context.store,
      sessionId,
      expectedFence: fence,
      now: context.now(),
      exitObservedAt: observedAt,
      exitReason: exit.reason,
      ...((!exit.expected || cleanIdleEvict) && resumableJournal
        ? {
            unexpectedExitJournal: resumableJournal,
            ...(exit.expected ? { cleanIdleEvict: true } : {})
          }
        : {}),
      ...(exit.deathEvidenceKind ? { deathEvidenceKind: exit.deathEvidenceKind } : {}),
      ...(exit.outcomeLost ? { outcomeLost: true } : {}),
      ...(exit.failure ? { failure: exit.failure } : {})
    })
    released = true
  } catch (error) {
    context.logger.warn('settling a provider exit did not finish', {
      scope: 'exit-owner-release',
      sessionId,
      error
    })
  }
  if (context.route) {
    const { runtimeState, acknowledgeRelease } = context.route
    await evictStructuredAgentSession({
      sessionId,
      eventSink: runtimeState.eventSinkFor(sessionId),
      logger: context.logger,
      discardSink: () => runtimeState.discardEventSink(sessionId),
      acknowledgeRelease: () => acknowledgeRelease(sessionId)
    })
  }
  return released
}
