// The owner supplies the target and the content policy for its checkpoint store.
import { createHash } from 'node:crypto'
import { canonicalAgentSessionDigest } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type Database from '../../sqlite/sync-database'
import { isAdmissibleAgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { DeletedChats } from '../chat-deletion/deleted-chats'
import { readDeletedChats } from './journal-deleted-chats'
import { readJournalStoredRow } from './journal-stored-output-rows'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { journalDomainEventItem } from './journal-domain-item-removal'
import { appendJournalSqlEvent } from './journal-sql-event-tail'
import { journalDomainUnsettledInputs } from './journal-domain-input-populations'
import { JournalSqlScope } from './journal-sql-scope'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './database/journal-domain-migrations'

type DB = Database.Database
export type HistoryTarget = { workspaceId: string; sessionId: string }
type Cut = { identity: string; through: number; prefix: string }
export type HistoryCheckpoint = {
  version: 1
  base: Cut
  through: number
  items: AgentJournalRenderItem[]
}
export type HistoryAdmission = (item: Readonly<AgentJournalRenderItem>) => boolean
const MAX_ITEMS = 2048
const MAX_BYTES = 4 * 1024 * 1024
function requireHistory(ok: unknown, reason: string): asserts ok {
  if (!ok) {
    throw new Error(`chat checkpoint: ${reason}`)
  }
}
function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function head(db: DB, target: HistoryTarget) {
  requireHistory(db.isTransaction, 'owner transaction required')
  requireHistory(
    db.pragma('user_version', { simple: true }) === JOURNAL_DOMAIN_SCHEMA_VERSION,
    'schema'
  )
  const r = db
    .prepare(`SELECT h.epoch,h.context_boundary,h.last_sequence,
    r.adopted_native_id AS native,json_extract(r.record_json,'$.provider') AS provider
    FROM journal_chat_state h JOIN agent_session_records r USING(session_id)
    WHERE h.workspace_id=? AND h.session_id=? AND json_extract(r.record_json,'$.location.workspaceId')=h.workspace_id`)
    .get(target.workspaceId, target.sessionId)
  requireHistory(
    r &&
      typeof r.epoch === 'string' &&
      typeof r.native === 'string' &&
      (r.provider === 'claude' || r.provider === 'codex'),
    'missing, foreign or unsupported session'
  )
  const deleted = new DeletedChats(readDeletedChats(db))
  requireHistory(
    !deleted.hasSession(target.sessionId) &&
      !deleted.hasConversation({
        provider: r.provider,
        providerSessionId: r.native
      }),
    'deleted'
  )
  return {
    epoch: r.epoch,
    through: Number(r.last_sequence),
    identity: digest([
      target.workspaceId,
      target.sessionId,
      r.provider,
      r.native,
      r.epoch,
      r.context_boundary
    ])
  }
}

function prefix(db: DB, sessionId: string, epoch: string, through: number): string {
  const hash = createHash('sha256')
  const budget = db
    .prepare(`SELECT COUNT(*) n, COALESCE(SUM(length(CAST(payload_json AS BLOB)) + COALESCE(length(output_blob),0)),0) bytes
    FROM journal_items WHERE session_id=? AND epoch=? AND sequence<=?`)
    .get(sessionId, epoch, through)!
  requireHistory(Number(budget.n) <= MAX_ITEMS && Number(budget.bytes) <= MAX_BYTES, 'size')
  for (const row of db
    .prepare(`SELECT payload_json,item_owner_json,output_blob,hidden FROM journal_items
    WHERE session_id=? AND epoch=? AND sequence<=? ORDER BY sequence,sequence_index,ordinal`)
    .iterate(sessionId, epoch, through)) {
    // A provider reopen may reassert an unchanged item at a new revision.
    const { revision: _revision, ...item } = readJournalStoredRow(db, [sessionId, epoch], row)
    hash.update(canonicalAgentSessionDigest({ hidden: row.hidden, item })).update('\n')
  }
  return hash.digest('hex')
}
function settled(db: DB, sessionId: string, epoch: string) {
  const scope = new JournalSqlScope(db, sessionId, epoch)
  requireHistory(
    !db
      .prepare(`SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND
    (live_work=1 OR lifecycle_state='running') LIMIT 1`)
      .get(sessionId, epoch) &&
      journalDomainUnsettledInputs(scope).next().done &&
      !db
        .prepare(
          `SELECT 1 FROM journal_queue_cards WHERE session_id=? AND epoch=? AND state='waiting' LIMIT 1`
        )
        .get(sessionId, epoch),
    'unsettled'
  )
}

// Capture this coordinate in the transaction used to freeze the older disk checkpoint.
export function historyCheckpointBase(db: DB, target: HistoryTarget): Cut {
  const h = head(db, target)
  settled(db, target.sessionId, h.epoch)
  return {
    identity: h.identity,
    through: h.through,
    prefix: prefix(db, target.sessionId, h.epoch, h.through)
  }
}

function admit(item: AgentJournalRenderItem, policy: HistoryAdmission) {
  requireHistory(
    isAdmissibleAgentJournalRenderItem(item) && parseAgentJournalItemKey(item.itemId),
    'invalid item'
  )
  const b = item.body
  requireHistory(
    (b.kind === 'turn' && b.state === 'completed') ||
      (b.kind === 'message' &&
        (b.role === 'user' || b.role === 'assistant') &&
        b.blocks.length > 0 &&
        b.blocks.every(
          (x) => x.type === 'text' && Object.keys(x).every((k) => k === 'type' || k === 'text')
        ) &&
        Object.keys(b).every((k) =>
          ['kind', 'role', 'blocks', 'from', 'typedBy', 'completedAt'].includes(k)
        )) ||
      b.kind === 'agent-start',
    'unsupported history'
  )
  requireHistory(policy(item), 'content admission')
}

export function exportHistoryCheckpoint(
  db: DB,
  target: HistoryTarget,
  base: Cut,
  policy: HistoryAdmission
): HistoryCheckpoint {
  const h = head(db, target)
  requireHistory(
    base.identity === h.identity &&
      base.through <= h.through &&
      prefix(db, target.sessionId, h.epoch, base.through) === base.prefix,
    'diverged baseline'
  )
  settled(db, target.sessionId, h.epoch)
  const args = [target.sessionId, h.epoch, base.through] as const
  const budget = db
    .prepare(`SELECT COUNT(*) n,COALESCE(SUM(length(CAST(payload_json AS BLOB))+COALESCE(length(output_blob),0)),0) bytes
    FROM journal_items WHERE session_id=? AND epoch=? AND sequence>?`)
    .get(...args)!
  requireHistory(Number(budget.n) <= MAX_ITEMS && Number(budget.bytes) <= MAX_BYTES, 'size')
  const items: AgentJournalRenderItem[] = []
  for (const row of db
    .prepare(`SELECT payload_json,item_owner_json,hidden,output_blob FROM journal_items WHERE
    session_id=? AND epoch=? AND sequence>? ORDER BY sequence,sequence_index,ordinal`)
    .iterate(...args)) {
    requireHistory(!row.hidden && !row.output_blob, 'unsupported history')
    const item = readJournalStoredRow(db, [target.sessionId, h.epoch], row)
    admit(item, policy)
    items.push(item)
  }
  const packet = { version: 1 as const, base, through: h.through, items }
  requireHistory(Buffer.byteLength(JSON.stringify(packet)) <= MAX_BYTES, 'size')
  return packet
}

// Called under the stopped owner's writer transaction before reopening its tabs or starting providers.
export function installHistoryCheckpoint(
  db: DB,
  target: HistoryTarget,
  packet: HistoryCheckpoint,
  policy: HistoryAdmission
) {
  const h = head(db, target)
  requireHistory(packet.version === 1 && packet.base.identity === h.identity, 'wrong scope')
  requireHistory(
    Number.isSafeInteger(packet.through) &&
      packet.through >= packet.base.through &&
      Array.isArray(packet.items) &&
      packet.items.length <= MAX_ITEMS &&
      Buffer.byteLength(JSON.stringify(packet)) <= MAX_BYTES,
    'invalid packet'
  )
  const key = `chat.checkpoint.receipt.v1:${target.sessionId}`
  const receipt = digest(packet)
  if (
    db.prepare('SELECT value FROM agent_session_store_meta WHERE key=?').get(key)?.value === receipt
  ) {
    return 'already-installed'
  }
  requireHistory(
    h.through === packet.base.through &&
      prefix(db, target.sessionId, h.epoch, h.through) === packet.base.prefix,
    'local changed'
  )
  settled(db, target.sessionId, h.epoch)
  const dest = { sessionId: target.sessionId, epoch: h.epoch }
  let sequence = h.through
  let position = [packet.base.through, Number.MAX_SAFE_INTEGER]
  for (const item of packet.items) {
    admit(item, policy)
    const index = item.sequenceIndex ?? 0
    requireHistory(
      item.sequence <= packet.through &&
        (item.sequence > position[0]! || (item.sequence === position[0] && index > position[1]!)),
      'item order'
    )
    requireHistory(
      !db
        .prepare('SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?')
        .get(target.sessionId, h.epoch, item.itemId),
      'existing item'
    )
    position = [item.sequence, index]
    sequence += 1
    const written = writeJournalDomainCurrentItem(db, dest, {
      item: { ...item, sequence },
      ownerFence: 0,
      executionOwner: null,
      hidden: false,
      writtenSequence: sequence
    })
    appendJournalSqlEvent(db, dest, sequence, item.observedAt, {
      items: written.map(journalDomainEventItem),
      submissions: [],
      cards: []
    })
  }
  db.prepare('INSERT OR REPLACE INTO agent_session_store_meta(key,value) VALUES(?,?)').run(
    key,
    receipt
  )
  return 'installed'
}
