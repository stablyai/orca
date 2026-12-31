import { BOT_ITEM_DAY_MS } from '#shared/bots/items/bot-items'
import type SyncDatabase from '../../sqlite/sync-database'
import type { BotItemRecord } from './bot-items-schema'
import {
  BOT_ITEM_QUESTION_CHECK_BACK_WHY,
  BOT_ITEM_WAITING_CHECK_BACK_MS,
  BOT_ITEM_WAITING_CHECK_BACK_WHY
} from './bot-item-waiting-check-back'

const USAGE_LIMIT_WHY = 'usage-limit'

type Candidate = {
  uid: string
  ownerBotId: string
  waitNote: string | null
  question: number | null
  createdAt: number
}

function eligibleCheckBacks(
  activeBotIds: readonly string[],
  skipUids: readonly string[],
  questionDays: Record<string, number | null>,
  probe = false
): { sql: string; args: string[] } {
  const skipClause =
    skipUids.length > 0 ? ' AND items.uid NOT IN (SELECT value FROM json_each(?))' : ''
  // The probe schedules undelivered questions again. The writer never queues a second comment.
  const unchecked = (why: string, sentOnly = false) => `AND NOT EXISTS (
        SELECT 1 FROM item_events cb
        WHERE cb.item_uid = items.uid
          AND cb.id > ev.id ${sentOnly ? "AND cb.mail = 'sent'" : ''}
          AND cb.kind = 'commented'
          AND json_extract(cb.actor, '$.kind') = 'orca'
          AND json_extract(cb.actor, '$.why') = '${why}'
      )`
  const sql = `
    SELECT items.uid, items.owner_bot_id, ev.data AS wait_data, NULL AS question,
           ev.created_at, MAX(ev.created_at + ${BOT_ITEM_WAITING_CHECK_BACK_MS}, COALESCE(items.snoozed_until, 0)) AS due
    FROM items
    JOIN item_events ev ON ev.id = items.wait_event
    WHERE items.status = 'waiting'
      AND items.wait_event IS NOT NULL
      AND items.assignee_kind IS NULL
      AND items.owner_bot_id IN (SELECT value FROM json_each(?))${skipClause}
      AND NOT (
        json_extract(ev.actor, '$.kind') = 'orca'
        AND json_extract(ev.actor, '$.why') = '${USAGE_LIMIT_WHY}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM bot_pr_watches w
        WHERE w.item_uid = items.uid
          AND w.paused_reason IS NULL
      )
      ${unchecked(BOT_ITEM_WAITING_CHECK_BACK_WHY)}
    UNION ALL
    SELECT items.uid, items.owner_bot_id, NULL, ev.id, ev.created_at,
           MAX(ev.created_at + days.value * ${BOT_ITEM_DAY_MS}, COALESCE(items.snoozed_until, 0))
    FROM json_each(?) days
    CROSS JOIN items ON items.owner_bot_id = days.key
    JOIN item_events ev ON ev.id = items.question_event
    WHERE days.value IS NOT NULL AND items.status = 'needs_you'
      AND items.assignee_kind IS NULL
      AND json_extract(ev.actor, '$.kind') = 'bot'
      -- Moving the item cannot retire a linked native chat question.
      AND json_extract(ev.data, '$.chatQuestion') IS NULL
      ${unchecked(BOT_ITEM_QUESTION_CHECK_BACK_WHY, probe)}`
  const args: string[] = [JSON.stringify(activeBotIds)]
  if (skipUids.length > 0) {
    args.push(JSON.stringify(skipUids))
  }
  return { sql, args: [...args, JSON.stringify(questionDays)] }
}

/** Earliest timestamp when any eligible unchecked wait or question will be due, or null when none exist. */
export function readNextWaitingCheckBackAt(
  db: SyncDatabase,
  readOnly: boolean,
  activeBotIds: readonly string[],
  skipUids: readonly string[],
  questionDays: Record<string, number | null>
): number | null {
  if (readOnly || activeBotIds.length === 0) {
    return null
  }
  const { sql, args } = eligibleCheckBacks(activeBotIds, skipUids, questionDays, true)
  const row = db.prepare(`SELECT MIN(due) AS next_at FROM (${sql})`).get(...args)
  return typeof row?.next_at === 'number' ? row.next_at : null
}

function selectWaitingCheckBackCandidates(
  db: SyncDatabase,
  now: number,
  activeBotIds: readonly string[],
  skipUids: readonly string[],
  questionDays: Record<string, number | null>
): Candidate[] {
  const { sql, args } = eligibleCheckBacks(activeBotIds, skipUids, questionDays)
  return db
    .prepare(`SELECT * FROM (${sql}) WHERE due <= ?`)
    .all(...args, now)
    .map((row) => ({
      uid: String(row.uid),
      ownerBotId: String(row.owner_bot_id),
      waitNote: waitNoteFromJson(row.wait_data),
      question: typeof row.question === 'number' ? row.question : null,
      createdAt: Number(row.created_at)
    }))
}

/** Finds eligible waits and questions and appends one check-back comment each inside `transaction`. */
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
  skipUids: readonly string[],
  questionDays: Record<string, number | null>
): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
  if (store.readOnly || activeBotIds.length === 0) {
    return []
  }
  const candidates = () =>
    selectWaitingCheckBackCandidates(store.db, now, activeBotIds, skipUids, questionDays)
  // Recheck under the write lock in case an owner snoozed or answered after the probe.
  if (!candidates().length) {
    return []
  }
  const actor = { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY }
  return store.tx(() => {
    const checked: Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] = []
    for (const { uid, ownerBotId, waitNote, question, createdAt } of candidates()) {
      checked.push({ uid, ownerBotId })
      if (question !== null) {
        const days = Math.floor((now - createdAt) / BOT_ITEM_DAY_MS)
        const text = `Asked the bot to review a question open for ${days} ${days === 1 ? 'day' : 'days'}.`
        store.add(
          uid,
          { kind: 'orca', why: BOT_ITEM_QUESTION_CHECK_BACK_WHY },
          { text, question, askedAt: createdAt },
          now
        )
        continue
      }
      const text = waitNote
        ? `Waited 3 days on "${waitNote}" with nothing set to wake you.`
        : 'Waited 3 days with nothing set to wake you.'
      store.add(uid, actor, waitNote ? { text, note: waitNote } : { text }, now)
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
