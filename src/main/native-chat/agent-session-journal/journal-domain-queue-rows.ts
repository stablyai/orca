import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionCommandTurnIdentity } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { QueuedMessageRow, QueuedMessageState } from './queued-messages/queued-message-table'
import {
  extractJournalQueueCardOwner,
  hydrateJournalQueueCardOwner
} from './journal-item-owner-column'

type Target = { sessionId: string; epoch: string }

/** The current card and the content/state revision an edit hold or replacement addresses. */
export type JournalDomainQueueRow = { card: QueuedMessageRow; revision: number }

export const SELECT_JOURNAL_DOMAIN_QUEUE_ROW = `SELECT message_id, revision, state, position,
  payload_json, item_owner_json FROM journal_queue_cards`

export function readJournalDomainQueueRow(
  sessionId: string,
  row: SqliteRow,
  includeFingerprint = true
): JournalDomainQueueRow {
  const parsed: QueuedMessageRow = JSON.parse(String(row.payload_json))
  const card = hydrateJournalQueueCardOwner(parsed, row.item_owner_json)
  return {
    card: {
      ...card,
      messageId: String(row.message_id),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the state column is only ever written from a QueuedMessageRow state.
      state: String(row.state) as QueuedMessageState,
      position: Number(row.position),
      fingerprint: includeFingerprint ? agentSessionSendBodyFingerprint(sessionId, card.body) : ''
    },
    revision: Number(row.revision)
  }
}

export function journalDomainQueueRow(
  db: Database.Database,
  target: Target,
  messageId: string
): JournalDomainQueueRow | null {
  const row = db
    .prepare(`${SELECT_JOURNAL_DOMAIN_QUEUE_ROW} WHERE session_id=? AND epoch=? AND message_id=?`)
    .get(target.sessionId, target.epoch, messageId)
  return row ? readJournalDomainQueueRow(target.sessionId, row) : null
}

/** Whether an attempt admitted from this selected current card counts as the person's own input. */
export function journalDomainAdmittedPersonal(
  card: Pick<QueuedMessageRow, 'body' | 'unattended'>
): boolean {
  return card.unattended !== true && card.body.from === undefined
}

function commandTurnItemId(card: QueuedMessageRow): string | null {
  return card.state === 'returned' && card.body.command && card.consumedAs !== null
    ? agentJournalItemKey(structuredAgentSessionCommandTurnIdentity(card.consumedAs))
    : null
}

function payloadAndOwner(card: QueuedMessageRow): { payload: string; ownerJson: string | null } {
  const extracted = extractJournalQueueCardOwner(card)
  const {
    messageId: _id,
    position: _position,
    state: _state,
    fingerprint: _derived,
    ...rest
  } = extracted.card
  return { payload: JSON.stringify(rest), ownerJson: extracted.ownerJson }
}

export function insertJournalDomainQueueRow(
  db: Database.Database,
  target: Target,
  card: QueuedMessageRow
): void {
  const stored = payloadAndOwner(card)
  db.prepare(`INSERT INTO journal_queue_cards(session_id,epoch,message_id,revision,state,position,
      command_turn_item_id,payload_json,item_owner_json) VALUES(?,?,?,1,?,?,?,?,?)`).run(
    target.sessionId,
    target.epoch,
    card.messageId,
    card.state,
    card.position,
    commandTurnItemId(card),
    stored.payload,
    stored.ownerJson
  )
}

/** Rewrites content or state in place; the next revision ends edit holds on the addressed one. */
export function replaceJournalDomainQueueRow(
  db: Database.Database,
  target: Target,
  prior: JournalDomainQueueRow,
  card: QueuedMessageRow
): void {
  if (prior.card.messageId !== card.messageId || prior.card.position !== card.position) {
    throw new Error('journal queue replacement must keep its card and placement')
  }
  const stored = payloadAndOwner(card)
  const replaced = db
    .prepare(`UPDATE journal_queue_cards SET revision=revision+1, state=?, command_turn_item_id=?,
      payload_json=?, item_owner_json=? WHERE session_id=? AND epoch=? AND message_id=? AND revision=?`)
    .run(
      card.state,
      commandTurnItemId(card),
      stored.payload,
      stored.ownerJson,
      target.sessionId,
      target.epoch,
      card.messageId,
      prior.revision
    )
  if (replaced.changes !== 1) {
    throw new Error('journal queue card was already replaced')
  }
}

/**
 * A person's card queued to steer a turn before a restart goes as an ordinary next message: the
 * turn it meant is gone, and it must not join another, such as a mail turn. Like a hold reason the
 * delivery mode is neither content nor state, so the revision and edit holds survive it.
 */
export function downgradeJournalDomainRestartSteers(
  db: Database.Database,
  target: Target,
  since: number
): string[] {
  // Same terms as queuedBefore: no cursor, another epoch, or before the boundary.
  return db
    .prepare(`UPDATE journal_queue_cards SET payload_json=json_set(payload_json,'$.deliveryMode','queue')
      WHERE session_id=?1 AND epoch=?2 AND state='waiting'
        AND json_extract(payload_json,'$.deliveryMode')='steer'
        AND COALESCE(json_extract(payload_json,'$.unattended'),0)=0
        AND json_extract(payload_json,'$.body.from') IS NULL
        AND (json_extract(payload_json,'$.queuedAt') IS NULL
          OR json_extract(payload_json,'$.queuedAt.epoch')<>?2
          OR json_extract(payload_json,'$.queuedAt.sequence')<?3)
      RETURNING message_id`)
    .all(target.sessionId, target.epoch, since)
    .map((row) => String(row.message_id))
}

/** A hold reason is neither content nor state, so edit holds survive it. */
export function holdJournalDomainQueueRow(
  db: Database.Database,
  target: Target,
  prior: JournalDomainQueueRow,
  holdReason: string | null
): void {
  db.prepare(`UPDATE journal_queue_cards SET payload_json=json_set(payload_json,'$.holdReason',?)
    WHERE session_id=? AND epoch=? AND message_id=? AND revision=?`).run(
    holdReason,
    target.sessionId,
    target.epoch,
    prior.card.messageId,
    prior.revision
  )
}

/** Placement only: no body, revision or edit hold changes. */
export function placeJournalDomainQueueRow(
  db: Database.Database,
  target: Target,
  messageId: string,
  position: number
): void {
  db.prepare(`UPDATE journal_queue_cards SET position=?
    WHERE session_id=? AND epoch=? AND message_id=? AND state IN ('waiting','returned')`).run(
    position,
    target.sessionId,
    target.epoch,
    messageId
  )
}
