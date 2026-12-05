// One read-state call on a bot: a snapshot of its Needs you items, then the edit applied in the bot's
// serialized update against the cursor and marks as saved. An item write between the two that could make one of
// this bot's items count below the snapshot's newest event (`BotItemWriteRevisions`; never another bot's item
// writes) makes the snapshot stale, so the edit retries on a fresh one.
import type { Bot } from '../../shared/bot-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import {
  advanceBotItemIntentFence,
  applyBotItemReadEdit,
  isBotItemIntentStale,
  type BotItemIntent,
  type BotItemReadEdit,
  type BotItemsNeedsYouSnapshot
} from '../../shared/bots/bot-item-read-state'
import type { BotUpdateOptions } from './bot-controller-store'
import { BotItemError } from './bot-item-error'
import type { BotItemWriteRevisions } from './bot-item-write-revisions'
import { botShareUsable } from '../../shared/bots/bot-team-shares'
import { BotItemReadReconciler } from './bot-item-read-reconciler'

/** Snapshots tried before a call gives up on a consistent one. */
export const BOT_ITEM_READ_EDIT_ATTEMPTS = 3

/** How long a try waits on its snapshot: a cold or stuck store gives up the snapshot rather than holding the
 *  call, and the bot's other edits, behind it. */
export const BOT_ITEM_READ_SNAPSHOT_TIMEOUT_MS = 1_000

export type BotItemReadEditRequest = BotItemReadEdit & {
  intent?: BotItemIntent
  /** A teammate's Orca account: the call edits their own cursor, marks and fence, over their own items. Absent:
   *  the owner's. */
  reader?: string
}

/** Where a bot's reconcile for one person waits: the owner's under the bot's id alone. Bot ids hold no NUL. */
function readerKey(botId: string, reader: string | undefined): string {
  return reader === undefined ? botId : `${botId}\u0000${reader}`
}

/** Whether the bot is still shared with the teammate: a call or reconcile for a removed one writes nothing. */
function sharedWith(bot: Bot, account: string): boolean {
  return (
    bot.shares?.some(
      (share) => share.kind === 'account' && share.accountId === account && botShareUsable(share)
    ) ?? false
  )
}

export type BotItemReadEditHost = {
  /** The bot's Needs you snapshot; with `viewer`, a teammate's own (`needsYouSnapshot`). */
  snapshot: (botId: string, viewer?: string) => Promise<BotItemsNeedsYouSnapshot>
  /** Item writes, counted before each is sent to the bots DB worker, which runs calls in order. */
  writes: Pick<BotItemWriteRevisions, 'readStateRevision' | 'readStateUnchanged'>
  /** The profile whose items and bots an edit reads: a switch between its snapshot and its write collides. */
  profile: () => string
  /** The bot's serialized update: the edit reads the bot as saved; null writes nothing, and so does a false
   *  `stillCurrent`, asked after the update's last await, right before the save. */
  update: (
    botId: string,
    edit: (bot: Bot) => BotHostUpdates | null,
    options?: BotUpdateOptions
  ) => Promise<Bot>
}

/** The bot's update for one call, or null when it changes nothing. Any call whose `intent` is numbered at or
 *  below its client's last applied one (a Mark all read or a mark; a plain visit sends none) is refused with
 *  `item_changed` and nothing applied, so a late or repeated call never undoes a later decision, such as a Read
 *  replacing an Unread. That number is then spent: the client reads the host's state again, and sends a new number
 *  only for a user decision still to apply. */
export function botItemReadUpdates(
  bot: Bot,
  snapshot: BotItemsNeedsYouSnapshot | null,
  now: number,
  request: BotItemReadEditRequest
): BotHostUpdates | null {
  const { intent, reader, ...edit } = request
  if (reader !== undefined && !sharedWith(bot, reader)) {
    return null
  }
  const fence = reader === undefined ? bot.itemIntentFence : bot.itemIntentFenceBy?.[reader]
  if (intent && isBotItemIntentStale(fence, intent)) {
    throw new BotItemError(
      'item_changed',
      edit.readAll
        ? 'A newer change to these items came first. Try Mark all read again.'
        : 'A newer change to these items came first.'
    )
  }
  const view =
    reader === undefined
      ? bot
      : {
          itemsSeen: bot.itemsSeenBy?.[reader],
          itemActivityMarks: bot.itemActivityMarksBy?.[reader],
          itemsStale: bot.itemsStale
        }
  const change = applyBotItemReadEdit(view, snapshot, now, edit)
  const advanced = intent ? advanceBotItemIntentFence(fence, intent) : null
  if (!change && !advanced) {
    return null
  }
  if (reader === undefined) {
    return { ...change, ...(advanced ? { itemIntentFence: advanced } : {}) }
  }
  // Only the teammate's own entries change; the owner's and every other teammate's stay as saved.
  return {
    ...(change
      ? {
          itemsSeenBy: { ...bot.itemsSeenBy, [reader]: change.itemsSeen },
          itemActivityMarksBy: { ...bot.itemActivityMarksBy, [reader]: change.itemActivityMarks }
        }
      : {}),
    ...(advanced ? { itemIntentFenceBy: { ...bot.itemIntentFenceBy, [reader]: advanced } } : {})
  }
}

/** Per host and bot, a snapshot read that outlasted its try and has not answered: the worker still holds it. */
const unansweredSnapshots = new WeakMap<BotItemReadEditHost, Map<string, Promise<void>>>()

/** The bot's snapshot, or null: the read failed, outlasted its bound, or an earlier one is still unanswered (another
 *  would only queue behind it in the worker). */
async function readSnapshot(
  host: BotItemReadEditHost,
  botId: string,
  reader: string | undefined
): Promise<BotItemsNeedsYouSnapshot | null> {
  const unanswered = unansweredSnapshots.get(host) ?? new Map<string, Promise<void>>()
  unansweredSnapshots.set(host, unanswered)
  const key = readerKey(botId, reader)
  if (unanswered.has(key)) {
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const read = reader === undefined ? host.snapshot(botId) : host.snapshot(botId, reader)
    const snapshot = await Promise.race([
      read,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), BOT_ITEM_READ_SNAPSHOT_TIMEOUT_MS)
        timer.unref?.()
      })
    ])
    if (!snapshot) {
      const settled = read.then(
        () => {},
        () => {}
      )
      unanswered.set(key, settled)
      void settled.then(() => {
        if (unanswered.get(key) === settled) {
          unanswered.delete(key)
        }
      })
      console.warn("[bots] items: reading a bot's Needs you snapshot timed out; editing without it")
    }
    return snapshot
  } catch (error) {
    console.warn(
      "[bots] items: reading a bot's Needs you snapshot failed; editing without it",
      error
    )
    return null
  } finally {
    clearTimeout(timer)
  }
}

export type BotItemSnapshotEditOutcome =
  | { kind: 'applied'; bot: Bot }
  | { kind: 'collided' }
  | { kind: 'stopped' }

/**
 * Up to three snapshot-based tries. The write revision and profile are read before each snapshot and checked inside
 * the serialized update, at apply time, with `now` taken there too, so a snooze that ends or an item that goes
 * stale meanwhile is judged as of the write; checked again just before the save, so an item write during the
 * update's home write collides too. No snapshot at all (failed, too slow, or one still unanswered) ends
 * the tries as collided. `alive` lets a background caller stop between steps.
 */
export async function editBotItemReadsOnSnapshot(
  host: BotItemReadEditHost,
  botId: string,
  request: BotItemReadEditRequest,
  alive: () => boolean = () => true
): Promise<BotItemSnapshotEditOutcome> {
  for (let attempt = 0; attempt < BOT_ITEM_READ_EDIT_ATTEMPTS; attempt++) {
    const revision = host.writes.readStateRevision()
    const profile = host.profile()
    const snapshot = await readSnapshot(host, botId, request.reader)
    if (!alive()) {
      return { kind: 'stopped' }
    }
    if (!snapshot) {
      return { kind: 'collided' }
    }
    const tried: { outcome: 'applied' | 'collided' | 'stopped' } = {
      outcome: 'applied'
    }
    const rows = snapshot.rows.map((row) => row.uid)
    // Stopped first: a stop or a closed store during the update's home write saves nothing.
    const current = (): boolean => {
      if (!alive()) {
        tried.outcome = 'stopped'
        return false
      }
      if (!host.writes.readStateUnchanged(revision, botId, rows) || host.profile() !== profile) {
        tried.outcome = 'collided'
        return false
      }
      return true
    }
    const bot = await host.update(
      botId,
      (saved) => (current() ? botItemReadUpdates(saved, snapshot, Date.now(), request) : null),
      { stillCurrent: current }
    )
    if (tried.outcome === 'stopped' || !alive()) {
      return { kind: 'stopped' }
    }
    if (tried.outcome === 'applied') {
      return { kind: 'applied', bot }
    }
  }
  return { kind: 'collided' }
}

/** What runs a bot's reconcile later, once a call fell back to an edit without a snapshot. `cap` is an older
 *  client's explicit `seenEventId`; undefined moves the cursor to the watermark. */
export type BotItemReadFollowUp = {
  settle: (botId: string, cap: number | undefined) => void
  schedule: (botId: string, cap: number | undefined) => void
}

/** The bot after a read-state call; `onSnapshot` is false when it landed without one (no cursor move or prune). */
export type BotItemReadEditResult = { bot: Bot; onSnapshot: boolean }

/**
 * A client's read-state call. Mark all read with no consistent snapshot after three tries is refused with
 * `item_changed` and nothing applied; a visit or MARK applies its marks without moving the cursor or pruning,
 * bounded without judging relevance, and a reconcile later moves the cursor.
 */
export async function editBotItemReads(
  host: BotItemReadEditHost,
  followUp: BotItemReadFollowUp,
  botId: string,
  request: BotItemReadEditRequest
): Promise<BotItemReadEditResult> {
  const outcome = await editBotItemReadsOnSnapshot(host, botId, request)
  const key = readerKey(botId, request.reader)
  if (outcome.kind === 'applied') {
    followUp.settle(key, request.seenEventId)
    return { bot: outcome.bot, onSnapshot: true }
  }
  if (request.readAll) {
    throw new BotItemError('item_changed', 'Items changed while marking them read. Try again.')
  }
  const bot = await host.update(botId, (current) =>
    botItemReadUpdates(current, null, Date.now(), request)
  )
  followUp.schedule(key, request.seenEventId)
  return { bot, onSnapshot: false }
}

/** A host's read-state edits on its bots' items, and the reconciles they leave pending. */
export class BotItemReadEdits {
  private reconciler: BotItemReadReconciler

  constructor(
    private readonly host: BotItemReadEditHost,
    private readonly warn: (error: unknown) => void = () => {}
  ) {
    this.reconciler = this.newReconciler()
  }

  edit(botId: string, request: BotItemReadEditRequest): Promise<BotItemReadEditResult> {
    return editBotItemReads(this.host, this.reconciler, botId, request)
  }

  /** Bots waiting for a reconcile. */
  get pendingReconciles(): number {
    return this.reconciler.pending
  }

  /** Every person's pending reconcile on the bot ends. */
  botDeleted(botId: string): void {
    this.reconciler.cancelWhere((key) => key === botId || key.startsWith(`${botId}\u0000`))
  }

  /** The items store closed: nothing pending runs again, and the next store starts with none pending. */
  storeClosed(): void {
    this.reconciler.stop()
    this.reconciler = this.newReconciler()
  }

  stop(): void {
    this.reconciler.stop()
  }

  private newReconciler(): BotItemReadReconciler {
    return new BotItemReadReconciler(async (key, cap, alive) => {
      const [botId = key, reader] = key.split('\u0000')
      const request = {
        ...(cap === undefined ? {} : { seenEventId: cap }),
        ...(reader === undefined ? {} : { reader })
      }
      return (await editBotItemReadsOnSnapshot(this.host, botId, request, alive)).kind
    }, this.warn)
  }
}
