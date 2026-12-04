import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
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

export function journalDomainQueueSelectSql(
  waitingOnly: boolean,
  includeClearMember: boolean,
  fromClause = 'FROM journal_queue_cards AS card'
): string {
  const bodyColumns = waitingOnly
    ? `CASE WHEN json_valid(card.payload_json)
        THEN json_extract(card.payload_json,'$.holdReason','$.queuedAt','$.unattended','$.deliveryMode','$.body.from','$.body.command')
      END AS meta_json,
      CASE WHEN NOT json_valid(card.payload_json) THEN card.payload_json END AS payload_json,
      card.item_owner_json`
    : `CASE WHEN card.state='waiting' THEN card.payload_json END AS payload_json,
      CASE WHEN card.state='waiting' THEN card.item_owner_json END AS item_owner_json`
  return `SELECT card.message_id,card.revision,card.state,card.position,
      ${bodyColumns},
      EXISTS(SELECT 1 FROM journal_edit_leases AS lease
        WHERE lease.session_id=card.session_id AND lease.epoch=card.epoch
          AND lease.message_id=card.message_id AND lease.card_revision=card.revision
          AND lease.expires_at>?) AS edit_held${
            includeClearMember
              ? `,EXISTS(SELECT 1 FROM journal_queue_clear_members member
        WHERE member.session_id=card.session_id AND member.epoch=card.epoch
          AND member.message_id=card.message_id) AS clear_member`
              : ''
          }
      ${fromClause}`
}

export type JournalDomainQueueCandidate = {
  messageId: string
  position: number
  state: QueuedMessageState
  holdReason: string | null
  queuedAt: AgentJournalCursor | null
  unattended?: boolean
  deliveryMode?: 'queue' | 'steer'
  hasCommand: boolean
  body: AgentJournalMessageItem
}

/** Projects only eligibility metadata so veto scans never materialize full card bodies across SQLite->JS. */
export function readJournalDomainQueueCandidate(row: SqliteRow): JournalDomainQueueCandidate {
  if (typeof row.meta_json !== 'string') {
    const { card } = readJournalDomainQueueRow('', row, { skipFingerprint: true })
    return {
      messageId: card.messageId,
      position: card.position,
      state: card.state,
      holdReason: card.holdReason,
      queuedAt: card.queuedAt,
      ...(card.unattended !== undefined ? { unattended: card.unattended } : {}),
      ...(card.deliveryMode !== undefined ? { deliveryMode: card.deliveryMode } : {}),
      hasCommand: Boolean(card.body.command),
      body: card.body
    }
  }
  const [holdReason, queuedAt, unattended, deliveryMode, rawFrom, rawCommand]: [
    string | null,
    AgentJournalCursor | null,
    boolean | null,
    'queue' | 'steer' | null,
    AgentMessageSource | null,
    unknown
  ] = JSON.parse(String(row.meta_json))
  let from = rawFrom ?? undefined
  if (from && typeof row.item_owner_json === 'string' && row.item_owner_json.length > 0) {
    from = hydrateJournalQueueCardOwner(
      {
        messageId: '',
        position: 0,
        body: { kind: 'message', role: 'user', blocks: [], from },
        fingerprint: '',
        state: 'waiting',
        holdReason: null,
        returnedReason: null,
        returnedRejection: null,
        consumedAs: null,
        queuedAt: null
      },
      row.item_owner_json
    ).body.from
  }
  return {
    messageId: String(row.message_id),
    position: Number(row.position),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the state column is only ever written from a QueuedMessageRow state.
    state: String(row.state) as QueuedMessageState,
    holdReason: typeof holdReason === 'string' ? holdReason : null,
    queuedAt: queuedAt ?? null,
    ...(typeof unattended === 'boolean' ? { unattended } : {}),
    ...(deliveryMode === 'steer' || deliveryMode === 'queue' ? { deliveryMode } : {}),
    hasCommand: Boolean(rawCommand),
    body: { kind: 'message', role: 'user', blocks: [], ...(from ? { from } : {}) }
  }
}

export function readJournalDomainQueueRow(
  sessionId: string,
  row: SqliteRow,
  options?: { skipFingerprint?: boolean }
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
      fingerprint: options?.skipFingerprint
        ? card.fingerprint
        : agentSessionSendBodyFingerprint(sessionId, card.body)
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
