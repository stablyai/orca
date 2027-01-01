import { z } from 'zod'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'
import { kimiMessageRowId } from '../../../acp/acp-dialects/kimi-message-row-id'
import type Database from '../../../sqlite/sync-database'
import type { SqliteRow } from '../../../sqlite/sqlite-statement'
import { journalForkAttachmentHeld } from '../forks/journal-fork-stage-state'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { removeJournalDomainItem } from '../items/journal-domain-item-removal'
import {
  JOURNAL_MAINTENANCE_MAX_RECORD_BYTES,
  journalItemRecordBytesExpr
} from '../items/journal-item-record-bytes'

const CURSOR = 'journal.kimi-reasoning-compaction.cursor'
const RETRY = 'journal.kimi-reasoning-compaction.retry:'
const RETRY_END = `${RETRY.slice(0, -1)};`
const SCAN = 512
const PAGE = 32
// After #80748 a normalized retry ID is indistinguishable from an older block ID.
const BEFORE_NORMALIZATION = Date.parse('2026-12-24T15:33:29Z')

function deferKimiReasoning(
  db: Database.Database,
  sessionId: string,
  epoch: string,
  after: number
): void {
  db.prepare('INSERT OR IGNORE INTO agent_session_store_meta(key,value) VALUES(?,?)').run(
    RETRY + JSON.stringify([sessionId, epoch]),
    String(after)
  )
}

// The rowid pass may have crossed unready import pages before their head was published.
export function retryImportedKimiReasoning(
  db: Database.Database,
  sessionId: string,
  epoch: string
): void {
  if (
    db
      .prepare(`SELECT 1 FROM agent_session_store_meta WHERE key=? AND EXISTS (
    SELECT 1 FROM journal_items WHERE session_id=? AND epoch=?
    AND item_id>='legacy:kimi:' AND item_id<'legacy:kimi;')`)
      .get(CURSOR, sessionId, epoch)
  ) {
    deferKimiReasoning(db, sessionId, epoch, 0)
  }
}

const fragment = lazyZodSchema(() =>
  z.strictObject({
    itemId: z.string(),
    revision: z.number(),
    sequence: z.number(),
    observedAt: z.number(),
    turnScope: z.strictObject({ kind: z.literal('turn'), turnItemId: z.string() }),
    body: z.strictObject({
      kind: z.literal('message'),
      role: z.literal('reasoning'),
      blocks: z.tuple([z.strictObject({ type: z.literal('text'), text: z.string() })])
    })
  })
)

function readFragment(db: Database.Database, row: SqliteRow) {
  const sessionId = String(row.session_id)
  const epoch = String(row.epoch)
  const key = parseAgentJournalItemKey(String(row.item_id))
  if (key?.provider !== 'legacy' || key.agent !== 'kimi' || key.sessionId !== sessionId) {
    return null
  }
  // A relay tags each block with its own sequence within the same relay.
  const match =
    /^item:p:([^:/#]+):\1\/message:\["(?:relay:(r-[\w-]+):\d+:)?(thought_[\d_]+)","reasoning"\]$/.exec(
      decodeURIComponentOrOriginal(key.recordId)
    )
  if (!match) {
    return null
  }
  const thought = match[3]!
  const step = kimiMessageRowId(thought)
  const block = Number(thought.slice(step.length + 1))
  if (step === thought || !Number.isSafeInteger(block)) {
    return null
  }

  const item = fragment.safeParse(JSON.parse(String(row.payload_json))).data
  if (
    !item ||
    item.itemId !== row.item_id ||
    item.revision !== row.revision ||
    item.sequence !== row.sequence ||
    item.turnScope.turnItemId !== row.turn_item_id
  ) {
    return null
  }
  const turn = parseAgentJournalItemKey(item.turnScope.turnItemId)
  if (
    turn?.provider !== 'legacy' ||
    turn.agent !== 'kimi' ||
    turn.sessionId !== sessionId ||
    !turn.recordId.startsWith(`turn-lifecycle:p:${match[1]}:`)
  ) {
    return null
  }

  const safe = db
    .prepare(`SELECT 1 FROM journal_items t JOIN journal_chat_state h
    ON h.session_id=t.session_id AND h.epoch=t.epoch
    WHERE t.session_id=?1 AND t.epoch=?2 AND t.item_id=?3 AND t.hidden=0 AND t.root=1
      AND t.kind='turn' AND t.lifecycle_state='completed' AND t.turn_completed_at>0 AND t.turn_completed_at<?4
      AND t.owner_fence=?5 AND t.sequence<?6 AND h.last_sequence>=?6 AND t.turn_id=?8
      AND NOT EXISTS (SELECT 1 FROM journal_items INDEXED BY journal_items_unsettled WHERE session_id=?1 AND epoch=?2
        AND hidden=0 AND (lifecycle_state IN ('running','pending') OR live_work=1))
      AND NOT EXISTS (SELECT 1 FROM journal_items INDEXED BY journal_items_visible_position WHERE session_id=?1 AND epoch=?2
        AND hidden=0 AND sequence=?6 AND item_id<>?7)
      AND NOT EXISTS (SELECT 1 FROM journal_items WHERE session_id=?1 AND epoch=?2
        AND hidden=0 AND opener_item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_items WHERE session_id=?1 AND epoch=?2
        AND hidden=0 AND turn_item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_item_aliases WHERE session_id=?1 AND epoch=?2 AND item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_item_aliases WHERE session_id=?1 AND epoch=?2 AND provider_item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_item_tombstones WHERE session_id=?1 AND epoch=?2 AND item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_item_subagent_names WHERE session_id=?1 AND epoch=?2 AND item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_input_end_observations WHERE session_id=?1 AND epoch=?2 AND source_item_key=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_submission_attempts WHERE session_id=?1 AND epoch=?2 AND current=1 AND item_id=?7)
      AND NOT EXISTS (SELECT 1 FROM journal_text_tail WHERE session_id=?1 AND epoch=?2 AND item_id=?7)`)
    .get(
      sessionId,
      epoch,
      item.turnScope.turnItemId,
      BEFORE_NORMALIZATION,
      row.owner_fence,
      item.sequence,
      item.itemId,
      turn.recordId.slice('turn-lifecycle:'.length)
    )
  if (!safe) {
    return null
  }
  return {
    item,
    sessionId,
    epoch,
    step,
    block,
    relay: match[2],
    rowid: Number(row.rowid),
    ordinal: Number(row.ordinal),
    ownerFence: Number(row.owner_fence),
    through: Number(row.kimi_compacted_through ?? item.sequence)
  }
}

type Fragment = NonNullable<ReturnType<typeof readFragment>>

function fold(db: Database.Database, group: Fragment[]): void {
  if (group.length < 2) {
    return
  }
  const first = group[0]!
  const { item, ordinal, ownerFence, sessionId, epoch } = first
  const target = { sessionId, epoch }
  const text = group.map((part) => part.item.body.blocks[0].text).join('')
  writeJournalDomainCurrentItem(db, target, {
    previous: { item, ordinal, hidden: false },
    item: {
      ...item,
      revision: item.revision + 1,
      body: { ...item.body, blocks: [{ type: 'text', text }] }
    },
    hidden: false,
    ownerFence
  })
  db.prepare('UPDATE journal_items SET kimi_compacted_through=? WHERE rowid=?').run(
    group.at(-1)!.through,
    first.rowid
  )
  for (const part of group.slice(1)) {
    removeJournalDomainItem(db, target, part.item.itemId, part.item.sequence, undefined, false)
  }
  // No partial replay of old identities, including from a client caught up at the former head.
  db.prepare(`UPDATE journal_chat_state SET last_sequence=last_sequence+1, retained_sequence=last_sequence+1
    WHERE session_id=? AND epoch=?`).run(sessionId, epoch)
}

/** The writer commits the survivor, tombstones and resume position in the same transaction. */
export function compactKimiReasoningPage(db: Database.Database) {
  const saved = db.prepare('SELECT value FROM agent_session_store_meta WHERE key=?').get(CURSOR)
  const kind = 'kimi-reasoning-compaction' as const
  let retry: { key: string; sessionId: string; epoch: string } | undefined
  const progress = String(saved?.value ?? '0')
  let cursor = Number(progress)
  if (progress === 'done' || progress.startsWith(RETRY)) {
    // Skip held chats in bounded windows, yielding until the next idle tick after a full pass.
    const pending = db
      .prepare(`SELECT key,value FROM agent_session_store_meta
      WHERE key>? AND key<? ORDER BY key LIMIT ?`)
      .all(progress === 'done' ? RETRY : progress, RETRY_END, PAGE)
    for (const row of pending) {
      const key = String(row.key)
      const [sessionId, epoch]: [string, string] = JSON.parse(key.slice(RETRY.length))
      if (journalForkAttachmentHeld(db, sessionId)) {
        continue
      }
      retry = { key, sessionId, epoch }
      cursor = Number(row.value)
      break
    }
    if (!retry) {
      const next = pending.length === PAGE ? String(pending.at(-1)!.key) : 'done'
      if (next !== progress) {
        db.prepare('UPDATE agent_session_store_meta SET value=? WHERE key=?').run(next, CURSOR)
      }
      return { kind, more: next !== 'done', deferred: pending.length > 0 || progress !== 'done' }
    }
  }
  const position = retry ? 'ordinal' : 'rowid'
  const scope = retry
    ? 'INDEXED BY journal_items_ordinal WHERE session_id=? AND epoch=? AND'
    : 'WHERE'
  const headers = db
    .prepare(`SELECT rowid, ${position} AS position, CASE WHEN hidden=0 AND root=1 AND kind='message'
    AND message_role='reasoning' AND item_id GLOB 'legacy:kimi:*' AND sequence_index=0
    AND lifecycle_state IS NULL AND live_work=0 AND execution_owner IS NULL AND item_owner_json IS NULL
    AND output_blob IS NULL AND detail_json IS NULL AND original_stop_note_json IS NULL
    AND wire_json IS NULL AND wire_blob IS NULL AND wire_bytes IS NULL
    THEN (${journalItemRecordBytesExpr(db)}) END AS bytes
    FROM journal_items ${scope} ${position}>? ORDER BY ${position} LIMIT ?`)
    .iterate(...(retry ? [retry.sessionId, retry.epoch] : []), cursor, SCAN)
  const read = db.prepare(`SELECT rowid, session_id, epoch, item_id, ordinal, owner_fence, revision,
    sequence, turn_item_id, kimi_compacted_through, payload_json FROM journal_items
    WHERE rowid=? AND json_valid(payload_json)`)
  const parts: (Fragment | null)[] = []
  let count = 0
  for (const header of headers) {
    cursor = Number(header.position)
    let next: Fragment | null = null
    if (
      header.bytes !== null &&
      Number(header.bytes) <= JOURNAL_MAINTENANCE_MAX_RECORD_BYTES / PAGE
    ) {
      const row = read.get(header.rowid)
      next = row ? readFragment(db, row) : null
      if (next && journalForkAttachmentHeld(db, next.sessionId)) {
        deferKimiReasoning(db, next.sessionId, next.epoch, next.ordinal - 1)
        next = null
      }
      count++
    }
    parts.push(next)
    if (count === PAGE) {
      break
    }
  }
  let group: Fragment[] = []
  for (const next of parts) {
    const last = group.at(-1)
    if (
      last &&
      (!next ||
        last.sessionId !== next.sessionId ||
        last.epoch !== next.epoch ||
        last.item.turnScope.turnItemId !== next.item.turnScope.turnItemId ||
        last.step !== next.step ||
        last.relay !== next.relay ||
        last.through + 1 !== next.item.sequence ||
        last.block + (last.through - last.item.sequence) + 1 !== next.block)
    ) {
      fold(db, group)
      group = []
    }
    if (next) {
      group.push(next)
    }
  }
  fold(db, group)
  const more = count === PAGE || parts.length === SCAN
  // Revisit the last survivor so a step may continue across page and process boundaries.
  const after = group.length ? group[0]![position] - 1 : cursor
  if (retry && !more) {
    db.prepare('DELETE FROM agent_session_store_meta WHERE key=?').run(retry.key)
  } else {
    db.prepare('INSERT OR REPLACE INTO agent_session_store_meta(key,value) VALUES(?,?)').run(
      retry?.key ?? CURSOR,
      more ? String(after) : 'done'
    )
  }
  return {
    kind,
    more:
      more ||
      !!db
        .prepare('SELECT 1 FROM agent_session_store_meta WHERE key>? AND key<? LIMIT 1')
        .get(RETRY, RETRY_END)
  }
}
