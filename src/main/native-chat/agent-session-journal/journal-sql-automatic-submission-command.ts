import { checkpointJournalRequestEvents } from './request-failures/journal-writer-request-events'
import type Database from '../../sqlite/sync-database'
import { structuredMessageSteeringOptionsDiffer } from '../../../shared/agent-session/options/codex-message-compiler'
import { queuedCardTurnOptions } from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { JournalAutomaticSubmissionResult } from './journal-automatic-submission'
import { selectJournalAutomaticSubmission } from './submissions/journal-domain-automatic-selection'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainQueueCommand } from './queued-messages/journal-domain-queue-command'
import { journalDomainEditLeaseDeadline } from './queued-messages/journal-domain-edit-leases'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { journalSqlFailure } from './journal-sql-failure'
import { finishJournalSqlCommand, journalSqlInputCoordinates } from './journal-sql-command-result'
import type { JournalWriterCommand } from './writing/journal-writer-command'

/** SQL owns the selected card, its sparse intent and its conversion failure policy. */
export function applyJournalSqlAutomaticSubmissionCommand(
  db: Database.Database,
  stateDirectory: string,
  command: JournalWriterCommand & {
    operation: Extract<JournalWriterCommand['operation'], { kind: 'automatic-submission' }>
  },
  savedAt: number
) {
  const { target, operation, facts } = command
  const automatic = facts?.automatic
  if (!automatic) {
    throw new Error('automatic submission requires captured live facts')
  }
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const { selection, selectionNow } = automatic
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(...scope.prefix)!
  const empty = (value: JournalAutomaticSubmissionResult) =>
    finishJournalSqlCommand(
      db,
      stateDirectory,
      { ...command, effects: undefined },
      {
        cursor: { epoch: target.epoch, sequence: Number(head.last_sequence) },
        inputChanged: false,
        items: [],
        cards: [],
        receipts: [],
        editDeadline: journalDomainEditLeaseDeadline(db, target, selectionNow)
      },
      value,
      []
    )
  if (selection.authority.handle !== target.ownerToken) {
    return empty({ kind: 'waiting' })
  }
  const selected = selectJournalAutomaticSubmission(scope, selection, selectionNow, {
    reopenFloor: facts.reopenFloor ?? null,
    mail: facts.mail,
    releasedMailTurn: facts.releasedMailTurn
  })
  if (selected.kind === 'needs-custody') {
    return empty({ kind: 'needs-custody', source: selected.source })
  }
  if (selected.kind === 'needs-owed-work') {
    return empty({ kind: 'needs-owed-work' })
  }
  if (selected.card && selected.owed === 'stale') {
    return queueChange(
      { kind: 'queue-withdraw', messageIds: [selected.card.messageId], systemMail: true },
      { kind: 'withdrawn', messageId: selected.card.messageId }
    )
  }
  const { card, steer } = selected
  // Read with the card in this one transaction, never captured before it: a pick lands wholly
  // before the claim, which runs on it, or after, for the next message.
  const effectiveCardOptions = card
    ? queuedCardTurnOptions(card, selection.cardPicksApply === true, selected.chat ?? undefined)
    : undefined
  if (
    !card ||
    (steer &&
      (!selection.child?.ready ||
        selection.child.closing ||
        selection.child.stopping ||
        selected.command ||
        selection.child.fence !== operation.fence ||
        selection.authority.child?.fence !== selection.child.fence))
  ) {
    return empty({ kind: 'waiting' })
  }
  const tier = card.deliveryMode === 'steer' ? card.codexTierTarget : undefined
  const sameTarget =
    tier &&
    tier.turnId === selected.activeTurnId &&
    tier.fence === selection.child?.fence &&
    tier.acquisitionGeneration === selection.child.acquisitionGeneration
  const attempt = selection.tierAttempt
  if (
    attempt &&
    (!steer ||
      attempt.messageId !== card.messageId ||
      attempt.fingerprint !== card.fingerprint ||
      !sameTarget)
  ) {
    return empty({ kind: 'waiting' })
  }
  // A pending request says nothing about another card's compatibility. Keep its steer intent.
  if (steer && selection.steering.kind === 'codex-tier-unknown' && !attempt?.refused) {
    return empty({ kind: 'waiting' })
  }
  const differs =
    steer && structuredMessageSteeringOptionsDiffer(selection.steering, effectiveCardOptions)
  const stale = steer && tier && (!sameTarget || selection.steering.kind !== 'codex')
  const changeTier = differs && !attempt && sameTarget && effectiveCardOptions !== undefined
  // An expired target or a failed change sends only this card back to ordinary queue delivery.
  if (stale || attempt?.refused || (differs && !changeTier)) {
    return card.deliveryMode === 'steer'
      ? queueChange({ kind: 'queue-unsteer', messageId: card.messageId }, { kind: 'waiting' })
      : empty({ kind: 'waiting' })
  }
  // A guarded host passed exactly this card; any other, or an edited one, goes back to its guard.
  const { admitted } = automatic
  if (
    admitted !== undefined &&
    (admitted?.messageId !== card.messageId || admitted.fingerprint !== card.fingerprint)
  ) {
    return empty({
      kind: 'needs-admission',
      messageId: card.messageId,
      fingerprint: card.fingerprint,
      body: card.body,
      ...(card.targetSelection ? { targetSelection: card.targetSelection } : {})
    })
  }
  // Leave the writer lane before contacting Codex. Re-select and guard the same card afterwards.
  if (changeTier) {
    return empty({
      kind: 'needs-codex-tier',
      messageId: card.messageId,
      fingerprint: card.fingerprint,
      target: tier,
      options: effectiveCardOptions
    })
  }
  const restoreRequestEvents = checkpointJournalRequestEvents(db)
  db.exec('SAVEPOINT journal_automatic_submission')
  try {
    const result = applyJournalDomainSubmission(
      db,
      stateDirectory,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: operation.clientMessageId,
          fence: operation.fence,
          origin: 'host',
          handoverRecorded: true,
          queuedMessageId: card.messageId,
          // Another agent's card names its sender kind, so selection can tell its in-flight mail
          // without rereading the card.
          ...(card.body.from?.kind === 'agent' ? { source: { kind: 'agent' as const } } : {}),
          body: card.body,
          payloadFingerprint: card.fingerprint,
          ...(effectiveCardOptions !== undefined ? { options: effectiveCardOptions } : {}),
          ...(selection.cardPicksApply && card.targetSelection
            ? { targetSelection: card.targetSelection }
            : {})
        }
      },
      facts,
      savedAt
    )
    const commit = finishJournalSqlCommand(
      db,
      stateDirectory,
      command,
      {
        ...result,
        editDeadline: journalDomainEditLeaseDeadline(db, target, selectionNow)
      },
      {
        kind: 'claimed',
        messageId: card.messageId,
        clientMessageId: operation.clientMessageId,
        body: card.body,
        steer: steer === true,
        ...(card.targetSelection ? { targetSelection: card.targetSelection } : {})
      } satisfies JournalAutomaticSubmissionResult,
      journalSqlInputCoordinates(target.epoch, result.coordinates),
      result.items.map((item) => item.itemId)
    )
    db.exec('RELEASE journal_automatic_submission')
    return commit
  } catch (error) {
    db.exec('ROLLBACK TO journal_automatic_submission')
    restoreRequestEvents()
    db.exec('RELEASE journal_automatic_submission')
    return queueChange(
      {
        kind: 'queue-hold',
        messageIds: [card.messageId],
        reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
      },
      {
        kind: 'failed',
        messageId: card.messageId,
        failure: journalSqlFailure(error)
      }
    )
  }

  function queueChange(
    change: Extract<
      Parameters<typeof applyJournalDomainQueueCommand>[3],
      { kind: 'queue-hold' | 'queue-withdraw' | 'queue-unsteer' }
    >,
    value: JournalAutomaticSubmissionResult
  ) {
    const result = applyJournalDomainQueueCommand(db, stateDirectory, target, change, savedAt)
    return finishJournalSqlCommand(
      db,
      stateDirectory,
      { ...command, effects: undefined },
      {
        ...result,
        items: [],
        receipts: [],
        editDeadline: journalDomainEditLeaseDeadline(db, target, selectionNow)
      },
      value,
      result.inputChanged
        ? [{ kind: 'queue', epoch: target.epoch, seq: result.cursor.sequence }]
        : []
    )
  }
}
