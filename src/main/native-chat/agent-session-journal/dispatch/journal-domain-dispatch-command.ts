import type Database from '../../../sqlite/sync-database'
import {
  agentSessionSendCarriesStoppedHistory,
  agentSessionSendDeliversStoppedHistory,
  agentSessionStoppedHistoryOwed,
  selectStoppedHistory
} from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { JournalDomainDispatchOperation } from './journal-domain-dispatch'
import type { JournalWriterOperation } from '../writing/journal-writer-command'
import type { JournalDomainSubmissionTarget } from '../submissions/journal-domain-submission-records'
import { readJournalDomainSubmissionBody } from '../submissions/journal-domain-submission-records'
import { applyJournalDomainDispatch } from './journal-domain-dispatch'
import { journalDomainStoppedHistoryInputs } from '../stops/journal-domain-stopped-inputs'
import { journalDomainSubmission } from '../status/journal-domain-status-inputs'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { journalDomainInputCommit } from '../input-order/journal-domain-input-commit'

/** A send is read first and claimed last, right before its provider write; the claim takes its stopped text. */
export function applyJournalDomainDispatchCommand(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: JournalDomainDispatchOperation | Extract<JournalWriterOperation, { kind: 'handover' }>,
  savedAt: number
) {
  if (operation.kind !== 'handover') {
    return applyJournalDomainDispatch(db, target, operation, savedAt)
  }
  const { input } = operation
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const unchanged = () => {
    const head = db
      .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
      .get(target.sessionId, target.epoch)
    if (!head) {
      throw new Error('journal handover targets a retired chat epoch')
    }
    const cursor = { epoch: target.epoch, sequence: Number(head.last_sequence) }
    return { ...journalDomainInputCommit(cursor, null), coordinates: [] }
  }
  if ('renew' in input) {
    const { acceptedSequence, renew, ...claim } = input
    const send = journalDomainSubmission(scope, input.clientMessageId)
    // Withdrawn, settled or another attempt's since it was read: nothing may be written for it.
    if (
      send?.dispatchState !== 'pending' ||
      send.acceptedSequence !== acceptedSequence ||
      send.handedOverAt !== (renew ? input.handedOverAt : undefined)
    ) {
      return { ...unchanged(), value: false }
    }
    const operation = { kind: 'dispatch' as const, input: { ...claim, state: 'pending' as const } }
    return { ...applyJournalDomainDispatch(db, target, operation, savedAt), value: true }
  }
  // A queued unattended send can also have no sender. Only a personal admission carries stopped text.
  const personal = journalDomainSubmission(scope, input.clientMessageId, 'personal') !== undefined
  const canCarry =
    input.turnScope.kind === 'thread' &&
    agentSessionSendDeliversStoppedHistory(personal, input.body) &&
    agentSessionSendCarriesStoppedHistory(input.body)
  const floor = canCarry ? new JournalSqlStatusContext(scope).contextFloor() : 0
  const carried = canCarry
    ? selectStoppedHistory(
        agentSessionStoppedHistoryOwed({
          submissions: journalDomainStoppedHistoryInputs(scope, input.clientMessageId, floor),
          carried: new Map(),
          clearSequence: floor,
          body: (id) => readJournalDomainSubmissionBody(db, target, id)
        }),
        input.body
      )
    : null
  if (input.provider) {
    // A Stop can take the send back before its claim; its card's outcome depends on this agent.
    db.prepare(`UPDATE journal_submission_attempts SET facts_json=json_set(facts_json,'$.preparedBy',?)
      WHERE session_id=? AND epoch=? AND message_id=? AND current=1`).run(
      input.provider,
      target.sessionId,
      target.epoch,
      input.clientMessageId
    )
  }
  return { ...unchanged(), value: { carried, personal, at: savedAt } }
}
