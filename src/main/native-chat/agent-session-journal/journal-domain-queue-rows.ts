import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionCommandTurnIdentity } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { QueuedMessageRow, QueuedMessageState } from './queued-messages/queued-message-table'
import {
  extractJournalQueueCardOwner,
  hydrateJournalQueueCardOwner
} from './items/journal-item-owner-column'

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
  // Older hosts copied the next message’s staged switch onto queued conversation commands.
  if (card.body.command && card.targetSelection) {
    delete card.targetSelection
  }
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

export { journalDomainAdmittedPersonal } from './queued-messages/queued-message-table'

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

/** Room in front of the queue for sends that come back later, each after the one before. */
const CAME_BACK_ROOM = 1024

/** Where an unsent direct send comes back: behind those accepted before it, ahead of the cards
 *  still waiting for their first send. */
export function cameBackQueuePosition(
  db: Database.Database,
  target: Target,
  acceptedSequence: number
): number {
  const firstUnsent = db
    .prepare(`SELECT position FROM journal_queue_cards AS card INDEXED BY journal_queue_order
      WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting'
        AND NOT EXISTS(SELECT 1 FROM journal_submission_attempts AS attempt
          WHERE attempt.session_id=card.session_id AND attempt.epoch=card.epoch AND attempt.current=1
            AND attempt.message_id=card.message_id AND attempt.admission_family_id IS NULL)
      ORDER BY position LIMIT 1`)
    .get(target.sessionId, target.epoch)
  // Nearest first, so a long queue's bodies are not all parsed.
  const before = db
    .prepare(`SELECT position FROM journal_queue_cards INDEXED BY journal_queue_order
      WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND position<?
        AND (json_extract(payload_json,'$.queuedAt.epoch')=epoch
          AND json_extract(payload_json,'$.queuedAt.sequence')>?) IS NOT 1
      ORDER BY position DESC LIMIT 1`)
    .get(
      target.sessionId,
      target.epoch,
      Number(firstUnsent?.position ?? Infinity),
      acceptedSequence
    )
  if (!before) {
    const lowest = db
      .prepare(
        'SELECT MIN(position) AS position FROM journal_queue_cards WHERE session_id=? AND epoch=?'
      )
      .get(target.sessionId, target.epoch)
    return Math.min(0, Number(lowest?.position ?? 0)) - CAME_BACK_ROOM
  }
  const position = Number(before.position)
  // Settled cards keep their places, so they bound the gap too.
  const next = db
    .prepare(`SELECT MIN(position) AS position FROM journal_queue_cards
      WHERE session_id=? AND epoch=? AND position>?`)
    .get(target.sessionId, target.epoch, position)?.position
  return next == null || Number(next) > position + 1 ? position + 1 : (position + Number(next)) / 2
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
