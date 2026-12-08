// Note-only Waiting items past 3 days with nothing set to wake the bot: one Orca check-back
// comment per Waiting episode, driven on the automation minute tick at most once per 15 minutes
// and sleeping in memory whenever nothing is due.
import type { Bot } from '../../shared/bot-types'
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemAutomations } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'

/** Orca's one-time check-back on a note-only Waiting item after 3 days. */
export const BOT_ITEM_WAITING_CHECK_BACK_WHY = 'check_back'
export const BOT_ITEM_WAITING_CHECK_BACK_MS = 3 * 24 * 60 * 60 * 1000

const WAITING_CHECK_BACK_TICK_MS = 15 * 60 * 1000
const USAGE_LIMIT_WHY = 'usage-limit'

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
        AND json_extract(ev.actor, '$.why') = '${USAGE_LIMIT_WHY}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM item_events cb
        WHERE cb.item_uid = items.uid
          AND cb.id > items.wait_event
          AND cb.kind = 'commented'
          AND json_extract(cb.actor, '$.kind') = 'orca'
          AND json_extract(cb.actor, '$.why') = '${BOT_ITEM_WAITING_CHECK_BACK_WHY}'
      )
      AND NOT EXISTS (
        SELECT 1 FROM bot_pr_watches w
        WHERE w.item_uid = items.uid
          AND w.paused_reason IS NULL
      )`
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
      `SELECT MIN(MAX(ev.created_at + ?, COALESCE(items.snoozed_until, 0))) AS next_at${sql}`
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
         AND ev.created_at <= ?`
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
      const text = waitNote
        ? `Waited 3 days on "${waitNote}" with nothing set to wake you.`
        : 'Waited 3 days with nothing set to wake you.'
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

export type BotItemWaitingCheckBackDeps = {
  bots: () => readonly Pick<Bot, 'id' | 'paused'>[]
  automations: BotItemAutomations
  existingStore: () => Promise<Pick<
    BotItemsRemote,
    'itemsLinking' | 'nextWaitingCheckBackAt' | 'waitingCheckBacks'
  > | null>
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId'>[]) => void
  sendOwedMail: () => Promise<void>
}

/** Throttled in-memory driver for note-only Waiting check-backs: sleeps in memory until the next
 *  item is due or items/bots/automations change, avoiding idle DB worker restarts and no-op writes. */
export class BotItemWaitingCheckBacks {
  private lastTickAt: number | null = null
  private nextCheckAt: number | null = null
  private lastInputsKey: string | null = null
  private generation = 0
  private running = false

  constructor(private readonly deps: BotItemWaitingCheckBackDeps) {}

  noteChanged(): void {
    this.generation += 1
    this.nextCheckAt = null
  }

  reset(): void {
    this.generation += 1
    this.lastTickAt = null
    this.nextCheckAt = null
    this.lastInputsKey = null
  }

  async tick(now: number): Promise<void> {
    if (this.running) {
      return
    }
    const activeBotIds = this.deps
      .bots()
      .filter((bot) => !bot.paused)
      .map((bot) => bot.id)
    if (activeBotIds.length === 0) {
      return
    }
    const activeAutomationIds = this.deps
      .automations()
      .filter((entry) => entry.enabled)
      .map((entry) => entry.id)
    const inputsKey = `${activeBotIds.toSorted().join(',')}|${activeAutomationIds.toSorted().join(',')}`
    if (inputsKey !== this.lastInputsKey) {
      this.lastInputsKey = inputsKey
      this.generation += 1
      this.nextCheckAt = null
    }
    if (this.nextCheckAt !== null && now < this.nextCheckAt) {
      return
    }
    if (this.lastTickAt !== null && now - this.lastTickAt < WAITING_CHECK_BACK_TICK_MS) {
      return
    }
    this.running = true
    this.lastTickAt = now
    const gen = this.generation
    try {
      const store = await this.deps.existingStore()
      if (!store) {
        if (this.generation === gen) {
          this.nextCheckAt = Number.POSITIVE_INFINITY
        }
        return
      }
      const skipUids =
        activeAutomationIds.length > 0
          ? await store.itemsLinking('automation', activeAutomationIds)
          : []
      const nextAt = await store.nextWaitingCheckBackAt(activeBotIds, skipUids)
      if (nextAt === null || nextAt > now) {
        if (this.generation === gen) {
          this.nextCheckAt = nextAt ?? Number.POSITIVE_INFINITY
        }
        return
      }
      const changed = await store.waitingCheckBacks(now, activeBotIds, skipUids)
      if (changed.length > 0) {
        this.deps.changed(changed)
        await this.deps.sendOwedMail()
      }
      const afterGen = this.generation
      const nextAfter = await store.nextWaitingCheckBackAt(activeBotIds, skipUids)
      if (this.generation === afterGen) {
        this.nextCheckAt = nextAfter ?? Number.POSITIVE_INFINITY
      }
    } finally {
      this.running = false
    }
  }
}
