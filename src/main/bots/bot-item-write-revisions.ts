// The item writes sent to a host's store: counted host-wide (`value`, for workspace cleanup's recheck) and as a
// bot's read-state snapshot needs them, so another bot's item writes never unsettle it. Every BotItemsOp is
// classified exhaustively below so a new op fails typecheck until its reach over a snapshot is decided.
import type { BotItemsOp } from './bot-items-ops'
import { ProducerRevision } from '../runtime/sidebar-inputs/producer-revision'

/**
 * What a call can do to a bot's Needs you snapshot (its Needs you rows and the newest event), told from its
 * arguments before it is sent. A read-state edit moves the cursor no further than that newest event, and every
 * event by anyone but the owner becomes its item's `others_last_event_id`: a later one is above the cursor, so
 * the item stays unread whatever the edit saved. Only the owner's own writes keep an item's newest such event
 * while changing whether it counts, so only they reach a snapshot:
 * - `ownerSnooze`, `ownerComment`: the items they name, which count again (unsnoozed, or no longer stale) only if
 *   they were already the bot's Needs you rows;
 * - `ownerStatus`: any bot when it moves items to Needs you, as their bot is not known until the worker runs it;
 * - `reassign`: by the owner, the item it names (its activity refreshed, so no longer stale) and the bot it moves
 *   the item to, if any.
 * `all` reaches any snapshot: a write whose items are not known until the worker runs it.
 */
type ReadStateReach = 'none' | 'ownerSnooze' | 'ownerComment' | 'ownerStatus' | 'reassign' | 'all'

const OP_READ_STATE_REACH: Record<BotItemsOp, ReadStateReach> = {
  // Reads
  get: 'none',
  getStatus: 'none',
  byNumber: 'none',
  newestNumber: 'none',
  links: 'none',
  events: 'none',
  eventsBefore: 'none',
  linksTo: 'none',
  itemsLinking: 'none',
  activeCleanupHolds: 'none',
  reportFact: 'none',
  madeActsFor: 'none',
  linkedDispatchRefs: 'none',
  workingDispatchItemUids: 'none',
  list: 'none',
  needsYou: 'none',
  needsYouSnapshot: 'none',
  viewRows: 'none',
  showRows: 'none',
  closes: 'none',
  usageLimitWaitUids: 'none',
  ownerCommentByRequest: 'none',
  latestEventId: 'none',
  owedMail: 'none',
  owedCommentAttachmentUploads: 'none',
  prWatchByPr: 'none',
  // Writes outside the items table: PR watches, and the mail flag on events.
  prWatchArm: 'none',
  prWatchUpdate: 'none',
  prWatchMarkTerminal: 'none',
  prWatchSync: 'none',
  prWatchForgetBot: 'none',
  markMailSent: 'none',
  // A bot's or Orca's writes: each item change appends that actor's event.
  add: 'none',
  set: 'none',
  comment: 'none',
  close: 'none',
  link: 'none',
  linkStartedWorker: 'none',
  usageLimitWait: 'none',
  orcaComment: 'none',
  // The owner's writes.
  ownerSnooze: 'ownerSnooze',
  ownerComment: 'ownerComment',
  ownerStatus: 'ownerStatus',
  reassign: 'reassign',
  // Writes to whichever items link an automation: not known until the worker reads them.
  waitEnded: 'all'
}

/** Fixed, so nothing here grows with items or bots: two sharing a slot only cost a read-state edit a retry. */
const SLOTS = 1024

/** The slot an item's (or a bot's) writes count in; exported so tests can pick ones that share one, or don't. */
export function botItemWriteSlot(id: string): number {
  // FNV-1a.
  let hash = 0x811c9dc5
  for (let index = 0; index < id.length; index += 1) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0) % SLOTS
}

function hasUid(entry: unknown): entry is { uid: string } {
  return (
    typeof entry === 'object' && entry !== null && 'uid' in entry && typeof entry.uid === 'string'
  )
}

/** The argument field a reach reads, undefined when the argument is no object or lacks it. */
function field(value: unknown, key: 'items' | 'to' | 'kind' | 'botId'): unknown {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  switch (key) {
    case 'items':
      return 'items' in value ? value.items : undefined
    case 'to':
      return 'to' in value ? value.to : undefined
    case 'kind':
      return 'kind' in value ? value.kind : undefined
    case 'botId':
      return 'botId' in value ? value.botId : undefined
  }
}

type Reached = 'none' | 'all' | { items: readonly string[]; bots: readonly string[] }

/** The items and bots a call reaches, `all` when it reaches any or names none it can be held to. */
function reached(op: BotItemsOp, args: readonly unknown[]): Reached {
  const [first, second, third] = args
  switch (OP_READ_STATE_REACH[op]) {
    case 'none':
      return 'none'
    case 'ownerSnooze': {
      const items = field(first, 'items')
      return Array.isArray(items) && items.every(hasUid)
        ? { items: items.map((item) => item.uid), bots: [] }
        : 'all'
    }
    case 'ownerComment':
      return typeof first === 'string' ? { items: [first], bots: [] } : 'all'
    case 'ownerStatus': {
      // Any other move leaves an item out of Needs you, which a snapshot that still counts it only undercounts.
      // A destination it cannot read could be Needs you.
      const to = field(first, 'to')
      return typeof to !== 'string' || to === 'needs_you' ? 'all' : 'none'
    }
    case 'reassign': {
      if (field(third, 'kind') !== 'owner') {
        return field(third, 'kind') === 'bot' ? 'none' : 'all'
      }
      // The owner's event refreshes the item's activity wherever it goes: a stale Needs you item assigned to the
      // owner stays its bot's and counts again, and one moved to a bot counts there.
      const kind = field(second, 'kind')
      const botId = field(second, 'botId')
      if (typeof first !== 'string') {
        return 'all'
      }
      if (kind === 'owner') {
        return { items: [first], bots: [] }
      }
      return kind === 'bot' && typeof botId === 'string' ? { items: [first], bots: [botId] } : 'all'
    }
    case 'all':
      return 'all'
  }
}

/** What a bot's snapshot read was sent against. */
export type BotItemsReadStateRevision = { readonly all: number; readonly sequence: number }

export class BotItemWriteRevisions extends ProducerRevision {
  /** Per slot, the last write sent that reached it, numbered in send order. */
  private readonly items = new Float64Array(SLOTS)
  private readonly bots = new Float64Array(SLOTS)
  private sequence = 0
  private all = 0

  /** Every call, before it is sent: the worker answers calls in the order they were sent. Host-wide `bump` stays
   *  the caller's, for writes. */
  sent(op: BotItemsOp, args: readonly unknown[] = []): void {
    const reach = reached(op, args)
    if (reach === 'none') {
      return
    }
    if (reach === 'all') {
      this.all += 1
      return
    }
    this.sequence += 1
    for (const uid of reach.items) {
      this.items[botItemWriteSlot(uid)] = this.sequence
    }
    for (const botId of reach.bots) {
      this.bots[botItemWriteSlot(botId)] = this.sequence
    }
  }

  /** The store closed: no read sent before stands. */
  closed(): void {
    this.all += 1
    this.bump()
  }

  /** Taken before a bot's snapshot read is sent. */
  readStateRevision(): BotItemsReadStateRevision {
    return { all: this.all, sequence: this.sequence }
  }

  /** True while nothing sent since `revision` could make one of `botId`'s items count in Needs you below the newest
   *  event its snapshot saw; `uids` are the snapshot's rows. */
  readStateUnchanged(
    revision: BotItemsReadStateRevision,
    botId: string,
    uids: readonly string[]
  ): boolean {
    return (
      revision.all === this.all &&
      this.bots[botItemWriteSlot(botId)]! <= revision.sequence &&
      uids.every((uid) => this.items[botItemWriteSlot(uid)]! <= revision.sequence)
    )
  }
}
