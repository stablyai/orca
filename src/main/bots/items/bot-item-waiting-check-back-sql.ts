// Bots DB worker SQL for 3-day note-only Waiting item check-backs.
import type SyncDatabase from '../../sqlite/sync-database'
import { TOLD_CLOSED_AT_SQL, TOLD_CLOSED_SQL, WAITS_FOR_CLOSE_SQL } from './bot-item-waits-for-item'
import type { BotItemRecord } from './bot-items-schema'
import {
  BOT_ITEM_USAGE_LIMIT_WAIT,
  BOT_ITEM_WAITING_CHECK_BACK_MS,
  BOT_ITEM_WAITING_CHECK_BACK_WHY
} from './bot-item-waiting-check-back'

/** Three days count anew once one of several items it waits for closed. */
const WAITED_SINCE_SQL = `MAX(ev.created_at, COALESCE(${TOLD_CLOSED_AT_SQL}, 0))`

type Candidate = { uid: string; ownerBotId: string; waitNote: string | null }

function eligibleWaitingWhere(
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): { sql: string; args: string[] } {
  const skipClause =
    skipUids.length > 0 ? ' AND items.uid NOT IN (SELECT value FROM json_each(?))' : ''
  const sql = `
    FROM items
    JOIN item_events ev ON ev.id = items.wait_event
    WHERE items.status = 'waiting'
      AND items.wait_event IS NOT NULL
      AND items.assignee_kind IS NULL
      AND items.owner_bot_id IN (SELECT value FROM json_each(?))${skipClause}
      AND NOT (
        json_extract(ev.actor, '$.kind') = 'orca'
        AND json_extract(ev.actor, '$.why') = '${BOT_ITEM_USAGE_LIMIT_WAIT}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM item_events cb
        WHERE cb.item_uid = items.uid
          AND cb.id > COALESCE(${TOLD_CLOSED_SQL}, items.wait_event)
          AND cb.kind = 'commented'
          AND json_extract(cb.actor, '$.kind') = 'orca'
          AND json_extract(cb.actor, '$.why') = '${BOT_ITEM_WAITING_CHECK_BACK_WHY}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM bot_pr_watches w
        WHERE w.item_uid = items.uid
          AND w.paused_reason IS NULL
      )
      AND (${TOLD_CLOSED_SQL} IS NULL OR ${WAITS_FOR_CLOSE_SQL})`
  const args: string[] = [JSON.stringify(activeBotIds)]
  if (skipUids.length > 0) {
    args.push(JSON.stringify(skipUids))
  }
  return { sql, args }
}

/** Earliest timestamp when any eligible unchecked Waiting item will be due, or null when none exist. */
export function readNextWaitingCheckBackAt(
  db: SyncDatabase,
  readOnly: boolean,
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): number | null {
  if (readOnly || activeBotIds.length === 0) {
    return null
  }
  const { sql, args } = eligibleWaitingWhere(activeBotIds, skipUids)
  const row = db
    .prepare(
      `SELECT MIN(MAX(${WAITED_SINCE_SQL} + ?, COALESCE(items.snoozed_until, 0))) AS next_at${sql}`
    )
    .get(BOT_ITEM_WAITING_CHECK_BACK_MS, ...args)
  return typeof row?.next_at === 'number' ? row.next_at : null
}

function selectWaitingCheckBackCandidates(
  db: SyncDatabase,
  now: number,
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): Candidate[] {
  const cutoff = now - BOT_ITEM_WAITING_CHECK_BACK_MS
  const { sql, args } = eligibleWaitingWhere(activeBotIds, skipUids)
  return db
    .prepare(
      `SELECT items.uid, items.owner_bot_id, ev.data AS wait_data${sql}
         AND (items.snoozed_until IS NULL OR items.snoozed_until <= ?)
         AND ${WAITED_SINCE_SQL} <= ?`
    )
    .all(...args, now, cutoff)
    .map((row) => ({
      uid: String(row.uid),
      ownerBotId: String(row.owner_bot_id),
      waitNote: waitNoteFromJson(row.wait_data)
    }))
}

/** Finds eligible note-only Waiting items and appends one check-back comment each inside `transaction`. */
export function runWaitingCheckBacks(
  store: {
    db: SyncDatabase
    readOnly: boolean
    tx: <T>(write: () => T) => T
    add: (
      uid: string,
      actor: { kind: 'orca'; why: string },
      data: Record<string, unknown>,
      now: number
    ) => void
  },
  now: number,
  activeBotIds: readonly string[],
  skipUids: readonly string[]
): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
  if (store.readOnly || activeBotIds.length === 0) {
    return []
  }
  // Read outside a write lock so a no-op call takes no BEGIN IMMEDIATE.
  if (selectWaitingCheckBackCandidates(store.db, now, activeBotIds, skipUids).length === 0) {
    return []
  }
  const actor = { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY }
  return store.tx(() => {
    const checked: Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] = []
    for (const { uid, ownerBotId, waitNote } of selectWaitingCheckBackCandidates(
      store.db,
      now,
      activeBotIds,
      skipUids
    )) {
      const text = waitNote ? `Waited 3 days on "${waitNote}".` : 'Waited 3 days.'
      store.add(uid, actor, waitNote ? { text, note: waitNote } : { text }, now)
      checked.push({ uid, ownerBotId })
    }
    return checked
  })
}

function waitNoteFromJson(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && 'note' in parsed) {
      const note = parsed.note
      return typeof note === 'string' && note.trim() ? note.trim() : null
    }
  } catch {
    // Malformed event payload: fall back to the note-less check-back wording.
  }
  return null
}
