// Note-only Waiting items past 3 days with nothing set to wake the bot: one Orca check-back
// comment per Waiting episode, driven on the automation minute tick at most once per 15 minutes.
import type { Bot } from '../../shared/bot-types'
import type SyncDatabase from '../sqlite/sync-database'
import type { BotItemAutomations } from './bot-items-link-join'
import type { BotItemsRemote } from './bot-items-ops'
import type { BotItemRecord } from './bot-items-schema'

/** Orca's one-time check-back on a note-only Waiting item after 3 days. */
export const BOT_ITEM_WAITING_CHECK_BACK_WHY = 'check_back'
export const BOT_ITEM_WAITING_CHECK_BACK_MS = 3 * 24 * 60 * 60 * 1000

const WAITING_CHECK_BACK_TICK_MS = 15 * 60 * 1000

type Candidate = { uid: string; ownerBotId: string; waitNote: string | null }

function selectWaitingCheckBackCandidates(
  db: SyncDatabase,
  now: number,
  usageLimitWhy: string,
  skip: ReadonlySet<string>
): Candidate[] {
  const cutoff = now - BOT_ITEM_WAITING_CHECK_BACK_MS
  return db
    .prepare(
      `SELECT items.uid, items.owner_bot_id, ev.data AS wait_data
       FROM items
       JOIN item_events ev ON ev.id = items.wait_event
       WHERE items.status = 'waiting'
         AND items.wait_event IS NOT NULL
         AND items.assignee_kind IS NULL
         AND (items.snoozed_until IS NULL OR items.snoozed_until <= ?)
         AND ev.created_at <= ?
         AND NOT (
           json_extract(ev.actor, '$.kind') = 'orca'
           AND json_extract(ev.actor, '$.why') = ?
         )
         AND NOT EXISTS (
           SELECT 1 FROM item_events cb
           WHERE cb.item_uid = items.uid
             AND cb.id > items.wait_event
             AND cb.kind = 'commented'
             AND json_extract(cb.actor, '$.kind') = 'orca'
             AND json_extract(cb.actor, '$.why') = ?
         )
         AND NOT EXISTS (
           SELECT 1 FROM bot_pr_watches w
           WHERE w.item_uid = items.uid
             AND w.paused_reason IS NULL
         )`
    )
    .all(now, cutoff, usageLimitWhy, BOT_ITEM_WAITING_CHECK_BACK_WHY)
    .flatMap((row) => {
      const uid = String(row.uid)
      return skip.has(uid)
        ? []
        : [{ uid, ownerBotId: String(row.owner_bot_id), waitNote: waitNoteFromJson(row.wait_data) }]
    })
}

/** Finds eligible note-only Waiting items and appends one check-back comment each inside `transaction`. */
export function runWaitingCheckBacks(
  store: {
    db: SyncDatabase
    readOnly: boolean
    tx: <T>(write: () => T) => T
    append: (
      uid: string,
      actor: { kind: 'orca'; why: string },
      data: Record<string, unknown>,
      now: number
    ) => void
  },
  now: number,
  skipUids: readonly string[]
): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
  if (store.readOnly) {
    return []
  }
  const skip = new Set(skipUids)
  // Read outside a write lock so the idle 15-minute pass takes no BEGIN IMMEDIATE when nothing is due.
  if (selectWaitingCheckBackCandidates(store.db, now, 'usage-limit', skip).length === 0) {
    return []
  }
  const actor = { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY }
  return store.tx(() => {
    const checked: Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] = []
    for (const { uid, ownerBotId, waitNote } of selectWaitingCheckBackCandidates(
      store.db,
      now,
      'usage-limit',
      skip
    )) {
      const text = waitNote
        ? `Waited 3 days on "${waitNote}" with nothing set to wake you.`
        : 'Waited 3 days with nothing set to wake you.'
      store.append(uid, actor, waitNote ? { text, note: waitNote } : { text }, now)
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
  bots: () => readonly Bot[]
  automations: BotItemAutomations
  existingStore: () => Promise<Pick<BotItemsRemote, 'itemsLinking' | 'waitingCheckBacks'> | null>
  changed: (items: readonly Pick<BotItemRecord, 'uid' | 'ownerBotId'>[]) => void
  sendOwedMail: () => Promise<void>
}

/** Throttled in-memory driver for note-only Waiting check-backs (at most one pass per 15 minutes). */
export class BotItemWaitingCheckBacks {
  private lastTickAt: number | null = null
  private running = false

  constructor(private readonly deps: BotItemWaitingCheckBackDeps) {}

  reset(): void {
    this.lastTickAt = null
  }

  async tick(now: number): Promise<void> {
    if (
      this.running ||
      (this.lastTickAt !== null && now - this.lastTickAt < WAITING_CHECK_BACK_TICK_MS)
    ) {
      return
    }
    if (this.deps.bots().length === 0) {
      return
    }
    this.running = true
    this.lastTickAt = now
    try {
      const store = await this.deps.existingStore()
      if (!store) {
        return
      }
      const activeAutomationIds = this.deps
        .automations()
        .filter((entry) => entry.enabled)
        .map((entry) => entry.id)
      const skipUids =
        activeAutomationIds.length > 0
          ? await store.itemsLinking('automation', activeAutomationIds)
          : []
      const changed = await store.waitingCheckBacks(now, skipUids)
      if (changed.length > 0) {
        this.deps.changed(changed)
        await this.deps.sendOwedMail()
      }
    } finally {
      this.running = false
    }
  }
}
