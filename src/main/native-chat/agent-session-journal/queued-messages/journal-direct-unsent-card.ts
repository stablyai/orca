import type Database from '../../../sqlite/sync-database'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { JournalDomainDispatchOperation } from '../dispatch/journal-domain-dispatch'
import { journalDomainDispatchInput } from '../dispatch/journal-domain-dispatch-attempt'
import { journalDomainQueueRow, insertJournalDomainQueueRow } from '../journal-domain-queue-rows'
import { journalDispatchRowApplies } from '../projection/journal-dispatch-settlement'
import type { ResolveDispatchInput } from '../journal-store-contracts'
import type {
  JournalDomainSubmissionAttempt,
  JournalDomainSubmissionCommit,
  JournalDomainSubmissionTarget
} from '../submissions/journal-domain-submission-records'
import { readJournalDomainSubmissionBody } from '../submissions/journal-domain-submission-records'
import type { QueuedMessageRow } from './queued-message-table'
import { unsentSendKeptAsCard } from './journal-unsent-send-hold'

/** A direct send proven unsent at late settlement had no card; keep its words as a waiting card
 * so a close or quit cannot lose a message that never reached the agent. */
function directUnsentCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  attempt: JournalDomainSubmissionAttempt
): AgentJournalMessageItem | undefined {
  const adm = attempt.admission
  return (
    unsentSendKeptAsCard(
      {
        ...attempt.submission,
        queuedMessageId: adm.familyId ?? undefined,
        origin: adm.origin ?? undefined,
        source: adm.sourceKind === null ? undefined : { kind: adm.sourceKind }
      },
      adm.body ?? readJournalDomainSubmissionBody(db, target, attempt.submission.clientMessageId)
    ) ?? undefined
  )
}

function insertUnsentCard(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  attempt: JournalDomainSubmissionAttempt,
  body: AgentJournalMessageItem
): QueuedMessageRow {
  const { submission, admission: adm } = attempt
  const first = db
    .prepare(
      'SELECT MIN(position) AS position FROM journal_queue_cards WHERE session_id=? AND epoch=?'
    )
    .get(target.sessionId, target.epoch)
  const position = Math.min(0, Number(first?.position ?? 0)) - 1
  const hasTargetOptions = Object.keys(submission.targetSelection?.options ?? {}).length > 0
  const providerHandle = adm.providerHandle
  const optionsAgent = providerHandle
    ? providerHandle.kind === 'opaque'
      ? providerHandle.agent
      : providerHandle.kind
    : undefined
  const card: QueuedMessageRow = {
    messageId: submission.clientMessageId,
    body,
    position,
    fingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
    state: 'waiting',
    holdReason: null,
    returnedReason: null,
    returnedRejection: null,
    consumedAs: null,
    queuedAt: { epoch: target.epoch, sequence: submission.submittedSequence ?? 0 },
    deliveryMode: 'queue',
    unattended: !attempt.admittedPersonal,
    ...(!hasTargetOptions && adm.options
      ? {
          options: adm.options,
          ...(optionsAgent ? { optionsAgent } : {})
        }
      : {}),
    ...(submission.targetSelection ? { targetSelection: submission.targetSelection } : {})
  }
  insertJournalDomainQueueRow(db, target, card)
  return card
}

/** Resolves a late unrun rejection and returns the input that keeps a direct send as a card. */
export function keepDirectUnsentInput(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: JournalDomainDispatchOperation,
  attempt: JournalDomainSubmissionAttempt | null,
  result: Pick<JournalDomainSubmissionCommit<unknown>, 'cards' | 'inputChanged'>
): ResolveDispatchInput {
  const input = journalDomainDispatchInput(operation, attempt?.submission)
  if (
    !attempt ||
    !journalDispatchRowApplies(attempt.submission) ||
    operation.kind !== 'late-dispatch' ||
    input.state !== 'rejected' ||
    operation.input.state !== 'rejected' ||
    operation.input.unrun !== true ||
    operation.input.requeueUnrun !== true ||
    operation.input.keptAsQueuedMessageId !== undefined ||
    attempt.submission.dispatchState === 'accepted' ||
    attempt.submission.queuedMessageId !== undefined ||
    journalDomainQueueRow(db, target, attempt.submission.clientMessageId)
  ) {
    return input
  }
  const body = directUnsentCard(db, target, attempt)
  if (!body) {
    return input
  }
  result.cards.push(insertUnsentCard(db, target, attempt, body))
  result.inputChanged = true
  return {
    ...input,
    rejection: { ...operation.input.rejection, neverReachedAgent: true },
    keptAsQueuedMessageId: attempt.submission.clientMessageId
  }
}
