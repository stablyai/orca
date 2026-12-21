import { CUSTOM_AGENT_HOLD } from './database/journal-custom-agent-holds'
import { isOpenCodeMode } from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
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

/** Keeps valid settings, flags unreadable ones, and carries their agent owner. */
export function queuedMessageOptionFields(
  options: QueuedMessageRow['options'] | null,
  optionsAgent: string | undefined,
  provided: boolean
): Pick<QueuedMessageRow, 'options' | 'optionsInvalid' | 'optionsAgent'> {
  return {
    ...(options ? { options } : provided && options === null ? { optionsInvalid: true } : {}),
    ...(provided && optionsAgent ? { optionsAgent } : {})
  }
}

function needsAgentHold(card: QueuedMessageRow): boolean {
  return (
    isOpenCodeMode(card.options?.interactionMode) ||
    isOpenCodeMode(card.targetSelection?.options?.interactionMode)
  )
}

function storedHold(card: QueuedMessageRow, reason: string | null): string | null {
  return reason ?? (needsAgentHold(card) ? CUSTOM_AGENT_HOLD : null)
}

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
      holdReason:
        card.holdReason === CUSTOM_AGENT_HOLD && needsAgentHold(card) ? null : card.holdReason,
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
  return {
    payload: JSON.stringify({ ...rest, holdReason: storedHold(card, card.holdReason) }),
    ownerJson: extracted.ownerJson
  }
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

/** A hold reason is neither content nor state, so edit holds survive it. */
export function holdJournalDomainQueueRow(
  db: Database.Database,
  target: Target,
  prior: JournalDomainQueueRow,
  holdReason: string | null
): void {
  db.prepare(`UPDATE journal_queue_cards SET payload_json=json_set(payload_json,'$.holdReason',?)
    WHERE session_id=? AND epoch=? AND message_id=? AND revision=?`).run(
    storedHold(prior.card, holdReason),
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
