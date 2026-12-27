import { BOT_ITEM_DAY_MS } from '#shared/bots/items/bot-items'
import type SyncDatabase from '../../sqlite/sync-database'
import type { BotItemRecord } from './bot-items-schema'
import {
  BOT_ITEM_WAITING_CHECK_BACK_MS,
  BOT_ITEM_WAITING_CHECK_BACK_WHY,
  type QuestionStaleDays
} from './bot-item-waiting-check-back'

const USAGE_LIMIT_WHY = 'usage-limit'

function eligibleCheckBacks(days: QuestionStaleDays, skipUids: readonly string[]) {
  const skipClause =
    skipUids.length > 0 ? ' AND items.uid NOT IN (SELECT value FROM json_each(?))' : ''
  const sql = `
    WITH active AS (SELECT key AS bot_id, value AS days FROM json_each(?))
    SELECT uid, owner_bot_id, wait_data, question_event, due_at FROM (
      SELECT items.uid, items.owner_bot_id, ev.data AS wait_data, NULL AS question_event,
             ev.id AS episode, MAX(ev.created_at + ?, COALESCE(items.snoozed_until, 0)) AS due_at
      FROM items
      JOIN item_events ev ON ev.id = items.wait_event
      WHERE items.status = 'waiting'
        AND items.wait_event IS NOT NULL
        AND items.assignee_kind IS NULL
        AND items.owner_bot_id IN (SELECT bot_id FROM active)${skipClause}
        AND NOT (
          json_extract(ev.actor, '$.kind') = 'orca'
          AND json_extract(ev.actor, '$.why') = '${USAGE_LIMIT_WHY}'
        )
        AND NOT EXISTS (
          SELECT 1 FROM bot_pr_watches w
          WHERE w.item_uid = items.uid
            AND w.paused_reason IS NULL
        )
      UNION ALL
      SELECT items.uid, items.owner_bot_id, NULL, items.question_event, ev.id,
             MAX(items.last_activity_at, COALESCE(items.snoozed_until, 0)) + active.days * ?
      FROM active
      JOIN items ON items.owner_bot_id = active.bot_id AND items.status = 'needs_you'
      JOIN item_events ev ON ev.id = items.question_event AND ev.item_uid = items.uid
      WHERE active.days IS NOT NULL
        AND items.assignee_kind IS NULL
        AND ev.kind = 'commented' AND json_extract(ev.actor, '$.kind') = 'bot'
    ) AS due
    WHERE NOT EXISTS (
      SELECT 1 FROM item_events cb
      WHERE cb.item_uid = due.uid AND cb.id > due.episode
        AND cb.kind = 'commented'
        AND json_extract(cb.actor, '$.kind') = 'orca'
        AND json_extract(cb.actor, '$.why') = '${BOT_ITEM_WAITING_CHECK_BACK_WHY}'
    )`
  const args = [JSON.stringify(days), BOT_ITEM_WAITING_CHECK_BACK_MS]
  if (skipUids.length > 0) {
    args.push(JSON.stringify(skipUids))
  }
  args.push(BOT_ITEM_DAY_MS)
  return { sql, args }
}

export function readNextWaitingCheckBackAt(
  db: SyncDatabase,
  readOnly: boolean,
  days: QuestionStaleDays,
  skipUids: readonly string[]
): number | null {
  if (readOnly || Object.keys(days).length === 0) {
    return null
  }
  const { sql, args } = eligibleCheckBacks(days, skipUids)
  const row = db.prepare(`SELECT MIN(due_at) AS next_at FROM (${sql})`).get(...args)
  return typeof row?.next_at === 'number' ? row.next_at : null
}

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
  days: QuestionStaleDays,
  skipUids: readonly string[]
): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
  if (store.readOnly || Object.keys(days).length === 0) {
    return []
  }
  const { sql, args } = eligibleCheckBacks(days, skipUids)
  const due = store.db.prepare(`${sql} AND due_at <= ?`)
  // Keep idle probes read-only and recheck under the write lock.
  if (!due.get(...args, now)) {
    return []
  }
  const actor = { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY }
  return store.tx(() => {
    const checked: Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] = []
    for (const row of due.all(...args, now)) {
      const uid = String(row.uid)
      const ownerBotId = String(row.owner_bot_id)
      if (typeof row.question_event === 'number') {
        const text = 'Asked the bot to check whether this question still needs an answer.'
        store.add(uid, actor, { text, questionEvent: row.question_event }, now)
      } else {
        const waitNote = waitNoteFromJson(row.wait_data)
        const text = waitNote
          ? `Waited 3 days on "${waitNote}" with nothing set to wake you.`
          : 'Waited 3 days with nothing set to wake you.'
        store.add(uid, actor, waitNote ? { text, note: waitNote } : { text }, now)
      }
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
