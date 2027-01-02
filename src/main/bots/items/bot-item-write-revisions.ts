// The item writes sent to a host's store: counted host-wide (`value`, for workspace cleanup's recheck) and per item,
// so an Activity mark prune's items read is unsettled only by writes that could change the items it read, never by
// another bot's. Every BotItemsOp is classified exhaustively below so a new op fails typecheck until its reach over
// `markFacts` rows is decided.
import type { BotItemsOp } from './bot-items-ops'
import { ProducerRevision } from '../../runtime/sidebar-inputs/producer-revision'

/** Which items' `markFacts` rows a call can change, told from its arguments before it is sent:
 *  `none` changes none; `uid` the item its first argument names; `add` only the item it creates, which no mark
 *  names unless the caller chose its uid; `ownerStatus` / `ownerSnooze` the items their input lists; `all` any. */
type BotItemMarkReach = 'none' | 'uid' | 'add' | 'ownerStatus' | 'ownerSnooze' | 'all'

const OP_MARK_REACH: Record<BotItemsOp, BotItemMarkReach> = {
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
  itemSlackOrigin: 'none',
  titleWhen: 'none',
  madeActsFor: 'none',
  slackIntentsDirty: 'none',
  slackIntentsDirtyPage: 'none',
  slackIntentsOpen: 'none',
  slackIntentsForItem: 'none',
  ackSlackIntent: 'none',
  setSlackIntentCard: 'none',
  retireSlackIntents: 'none',
  reconcileSlackIntents: 'none',
  linkedDispatchRefs: 'none',
  workingDispatchItemUids: 'none',
  list: 'none',
  chatsHoldingItems: 'none',
  openInChats: 'none',
  needsYou: 'none',
  chatsWithWork: 'none',
  stopped: 'none',
  markFacts: 'none',
  ownerStatusTargets: 'none',
  viewRows: 'none',
  showRows: 'none',
  ownerShowRows: 'none',
  closes: 'none',
  nextWaitingCheckBackAt: 'none',
  usageLimitWaitUids: 'none',
  ownerCommentByRequest: 'none',
  latestEventId: 'none',
  getForReminder: 'none',
  pendingReminders: 'none',
  acknowledgeReminders: 'none',
  owedMail: 'none',
  owedCommentAttachmentUploads: 'none',
  commentAttachmentUploads: 'none',
  prWatchByPr: 'none',
  readMovingItems: 'none',
  movedItemIds: 'none',
  botCommentUploads: 'none',
  openMovedCards: 'none',
  takesMovedItems: 'none',
  // Writes outside the items table: PR watches, and the mail flag on events.
  prWatchArm: 'none',
  prWatchUpdate: 'none',
  prWatchMarkTerminal: 'none',
  prWatchSync: 'none',
  prWatchForgetBot: 'none',
  markMailSent: 'none',
  // Writes to one named item. A reassign changes the item's owner, so a read for either bot names it.
  set: 'uid',
  comment: 'uid',
  close: 'uid',
  link: 'uid',
  reassign: 'uid',
  linkStartedWorker: 'uid',
  usageLimitWait: 'uid',
  orcaComment: 'uid',
  ownerComment: 'uid',
  add: 'add',
  ownerStatus: 'ownerStatus',
  ownerSnooze: 'ownerSnooze',
  // Writes to whichever items link an automation or wait past 3 days: not known until the worker reads them.
  waitEnded: 'all',
  waitingCheckBacks: 'all',
  forgetBot: 'all',
  writeMovedItems: 'all'
}

/** Fixed, so the guard holds no entry per item or bot: two items sharing a slot only cost a prune a retry. */
const SLOTS = 1024

/** The slot an item's writes count in; exported so tests can pick items that share one, or don't. */
export function botItemWriteSlot(uid: string): number {
  // FNV-1a.
  let hash = 0x811c9dc5
  for (let index = 0; index < uid.length; index += 1) {
    hash = Math.imul(hash ^ uid.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0) % SLOTS
}

function hasUid(entry: unknown): entry is { uid: string } {
  return (
    typeof entry === 'object' && entry !== null && 'uid' in entry && typeof entry.uid === 'string'
  )
}

/** The items a call names, or `all` when it names none it can be held to. */
function reachedUids(reach: BotItemMarkReach, args: readonly unknown[]): readonly string[] | 'all' {
  const [first] = args
  switch (reach) {
    case 'none':
      return []
    case 'uid':
      return typeof first === 'string' ? [first] : 'all'
    case 'add':
      // Without a uid the store makes a fresh one, which no device has seen to mark.
      return hasUid(first) ? [first.uid] : []
    case 'ownerStatus': {
      const uids =
        typeof first === 'object' && first !== null && 'uids' in first ? first.uids : null
      return Array.isArray(uids) && uids.every((uid) => typeof uid === 'string') ? uids : 'all'
    }
    case 'ownerSnooze': {
      const items =
        typeof first === 'object' && first !== null && 'items' in first ? first.items : null
      return Array.isArray(items) && items.every(hasUid) ? items.map((item) => item.uid) : 'all'
    }
    case 'all':
      return 'all'
  }
}

/** The items a write names; none for a read, and for a write that finds its items itself. */
export function itemsWrittenBy(op: BotItemsOp, args: readonly unknown[] = []): readonly string[] {
  const reach = OP_MARK_REACH[op]
  const uids = reach === 'add' ? [] : reachedUids(reach, args)
  return uids === 'all' ? [] : uids
}

/** The bot an added item is for, or an item is handed to. */
export function botGivenItem(op: BotItemsOp, args: readonly unknown[] = []): string | undefined {
  const given = op === 'add' ? args[0] : op === 'reassign' ? args[1] : undefined
  const name = op === 'add' ? 'ownerBotId' : 'botId'
  const botId: unknown = typeof given === 'object' && given ? Reflect.get(given, name) : undefined
  return typeof botId === 'string' ? botId : undefined
}

/** What an items read was sent against: the shared revision, and each named item's slot. */
export type BotItemsRevision = {
  readonly all: number
  readonly slots: readonly (readonly [number, number])[]
}

export class BotItemWriteRevisions extends ProducerRevision {
  private readonly slots = new Float64Array(SLOTS)
  private all = 0

  /** Every call, before it is sent: the worker answers calls in the order they were sent. Host-wide `bump` stays
   *  the caller's, for writes. */
  sent(op: BotItemsOp, args: readonly unknown[] = []): void {
    const uids = reachedUids(OP_MARK_REACH[op], args)
    if (uids === 'all') {
      this.all += 1
      return
    }
    for (const uid of uids) {
      this.slots[botItemWriteSlot(uid)] += 1
    }
  }

  /** The store closed: no read sent before stands, host-wide or per item. */
  closed(): void {
    this.all += 1
    this.bump()
  }

  /** Taken before a read of `uids` is sent. */
  itemsRevision(uids: readonly string[]): BotItemsRevision {
    const slots = [...new Set(uids.map(botItemWriteSlot))]
    return { all: this.all, slots: slots.map((slot) => [slot, this.slots[slot]!] as const) }
  }

  /** True while nothing that could change the read's items was sent since `itemsRevision`. */
  itemsUnchanged(revision: BotItemsRevision): boolean {
    return (
      revision.all === this.all &&
      revision.slots.every(([slot, value]) => this.slots[slot] === value)
    )
  }
}
