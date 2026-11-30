import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  LiveTextRead,
  LiveTextReaders
} from '../../journal-ingress/structured-agent-session-event-sink'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../../agent-session-journal/journal-sql-store'
import { isAppendOnlyLiveRow } from '../../journal-ingress/structured-agent-session-live-text-rows'
import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import { endsAgentSessionTurn } from '../../../../../shared/agent-session/view/live-read/agent-session-text-append'
import type { Subscriber } from './agent-session-subscribe-input'
import type { SubscriberLiveRow } from './agent-session-subscriber-live-text'

/** Replies a subscriber's last shortened rows were; one more than this is a reply long since saved. */
const SHORTENED_ROWS_KEPT = 16

/** A shortened reply row never grows on screen, so its live text needs no reading until its save.
 *  Other agents' timeline rows go whole each window, as before, so they are never held back. */
export function noteShortenedRow(subscriber: Subscriber, row: SubscriberLiveRow): void {
  if (row.sent.shortened !== true || !isAppendOnlyLiveRow(row.source)) {
    return
  }
  const shortened = (subscriber.liveShortened ??= new Set())
  shortened.delete(row.source.itemId)
  shortened.add(row.source.itemId)
  if (shortened.size > SHORTENED_ROWS_KEPT) {
    shortened.delete(shortened.values().next().value!)
  }
}

export type SubscriberLiveTextSource = readonly AgentJournalRenderItem[] | LiveTextRead

/** A viewer that opted in and says it is shown. Only it gets a Claude or Codex reply's newest
 *  text; every other subscriber, older phones and desktops included, gets what main sent it. */
export const shownViewer = (subscriber: Subscriber): boolean => subscriber.liveTextShown === true

/** A session's subscribers as each window fans out to them: shown viewers apart from the rest. */
export type LiveTextFanOut = {
  readers: LiveTextReaders | null
  groups: readonly LiveTextFanOutGroup[]
}

type LiveTextFanOutGroup = {
  shown: boolean
  members: readonly Subscriber[]
  readers: LiveTextReaders
  /** Members that may hold live rows; only they can be owed a window with nothing to send. */
  holders: Set<Subscriber>
}

// Each subscriber's current group's holders, so a subscriber sent live rows joins them.
const holdersBySubscriber = new WeakMap<Subscriber, Set<Subscriber>>()

/** A subscriber now holds live rows, so a window with nothing to send may still let go of them. */
export function noteLiveRowsHeld(subscriber: Subscriber): void {
  holdersBySubscriber.get(subscriber)?.add(subscriber)
}

/** The members a window delivers to: all of them when it has rows, else those holding some. */
export function* liveTextRecipients(
  group: LiveTextFanOutGroup,
  hasRows: boolean
): Iterable<Subscriber> {
  if (hasRows) {
    yield* group.members
    return
  }
  for (const holder of group.holders) {
    if (!holder.liveSent?.size) {
      group.holders.delete(holder)
    } else if (letsGoOfLiveRows(holder)) {
      yield holder
    }
  }
}

// Asked every streaming window, but its answer changes only when a subscriber of that session
// joins, leaves, or says it is shown or hidden; each reader's own state is read through it lazily.
const sessionFanOuts = new WeakMap<ReadonlyMap<string, Subscriber>, LiveTextFanOut>()

/** A subscriber joined or left this session, or one of its viewers said it is shown or hidden. */
export function noteLiveTextReadersChanged(
  subscribers: ReadonlyMap<string, Subscriber> | undefined
): void {
  const fanOut = subscribers && sessionFanOuts.get(subscribers)
  if (!fanOut) {
    return
  }
  sessionFanOuts.delete(subscribers)
  // The next lookup seeds new groups from each member's rows; the old ones keep no one alive.
  for (const group of fanOut.groups) {
    group.holders.clear()
    group.members.forEach((member) => holdersBySubscriber.delete(member))
  }
}

/** Who would read a session's live text; null while it has no subscriber. */
export const sessionLiveTextReaders = (
  subscribers: ReadonlyMap<string, Subscriber> | undefined
): LiveTextReaders | null => sessionLiveTextFanOut(subscribers).readers

export function sessionLiveTextFanOut(
  subscribers: ReadonlyMap<string, Subscriber> | undefined
): LiveTextFanOut {
  if (!subscribers) {
    return { readers: null, groups: [] }
  }
  let fanOut = sessionFanOuts.get(subscribers)
  if (!fanOut) {
    fanOut = groupedFanOut([...subscribers.values()])
    sessionFanOuts.set(subscribers, fanOut)
  }
  return fanOut
}

function groupedFanOut(all: readonly Subscriber[]): LiveTextFanOut {
  // Read as the fan-out reads: shown viewers apart from the rest, each with its own interest.
  const groups = [true, false].flatMap((shown) => {
    const members = all.filter((subscriber) => shownViewer(subscriber) === shown)
    if (members.length === 0) {
      return []
    }
    const holders = new Set(members.filter((member) => member.liveSent?.size))
    members.forEach((member) => holdersBySubscriber.set(member, holders))
    return [{ shown, members, readers: liveTextReadersOf(members, shown), holders }]
  })
  const readers =
    groups.length > 0
      ? {
          ...liveTextReadersOf(all, all.some(shownViewer)),
          groups: groups.map((group) => group.readers)
        }
      : null
  return { readers, groups }
}

/** A reader sent a reply's row whose append base is gone waits on its save, which restores it. */
const readerAwaitsBase = (reader: Subscriber, itemId: string): boolean =>
  reader.liveSent?.has(itemId) === true && reader.holdsTextBase?.(itemId) === false

/** Rows a live publication's frames carry, split so none passes `maxBytes`. */
export function framesWithin(rows: readonly SubscriberLiveRow[], maxBytes: number) {
  const frames: SubscriberLiveRow[][] = []
  let bytes = Infinity
  for (const row of rows) {
    if (bytes + row.bytes > maxBytes) {
      frames.push([])
      bytes = 0
    }
    frames.at(-1)!.push(row)
    bytes += row.bytes
  }
  return frames
}

/** What a reader holds after a publication: the rows it took, plus rows skipped for want of an
 *  append base, so those aren't sent whole again until their save restores the base. */
export function sentRowsAfter(
  subscriber: Subscriber,
  before: ReadonlyMap<string, SubscriberLiveRow> | undefined,
  rows: readonly SubscriberLiveRow[]
): Map<string, SubscriberLiveRow> {
  const next = new Map(rows.map((row) => [row.source.itemId, row]))
  before?.forEach((row, itemId) => {
    if (!next.has(itemId) && subscriber.holdsTextBase?.(itemId) === false) {
      next.set(itemId, row)
    }
  })
  return next
}

/** What one subscriber reads of the session's live text. */
export const subscriberLiveTextReaders = (subscriber: Subscriber): LiveTextReaders =>
  liveTextReadersOf([subscriber], shownViewer(subscriber))

function liveTextReadersOf(subscribers: Iterable<Subscriber>, shown: boolean): LiveTextReaders {
  const all = [...subscribers]
  const appenders = all.filter((subscriber) => subscriber.holdsTextBase !== undefined)
  if (appenders.length === 0) {
    return { appends: false, shown }
  }
  // A reader that takes whole rows takes every row, so none can be skipped for it.
  return appenders.length < all.length
    ? { appends: true, shown }
    : {
        appends: true,
        shown,
        takes: (itemId) => appenders.some((reader) => !reader.liveShortened?.has(itemId)),
        awaitsBase: (itemId) => appenders.every((reader) => readerAwaitsBase(reader, itemId))
      }
}

/** Live text goes only to a subscriber that has every journal row; one behind waits for catch-up. */
export function subscriberAtHead(subscriber: Subscriber, journal: AgentSessionJournal): boolean {
  const cursor = journal.cursor()
  return subscriber.cursor.epoch === cursor.epoch && subscriber.cursor.sequence === cursor.sequence
}

/** Tries a shown viewer's catch-up waits behind before it is sent its newest text. */
const SHOWN_TAIL_ATTEMPTS = 3

/** Viewers saying they are shown or hidden. A viewer that becomes shown is sent the newest live
 *  text once, in its own delivery order, after any catch-up already queued ahead of it. */
export class LiveTextViewerShows {
  /** Shown viewers whose tail every attempt found behind; the next catch-up sends it after itself. */
  private readonly owed = new WeakSet<Subscriber>()
  private readonly owedQueued = new WeakSet<Subscriber>()

  constructor(
    private readonly deps: {
      isActive: (subscriber: Subscriber) => boolean
      enqueue: (subscriber: Subscriber, deliver: () => Promise<unknown>) => void
      journal: (sessionId: string) => AgentSessionJournal | undefined
      sendTail: (subscriber: Subscriber, journal: AgentSessionJournal) => Promise<unknown>
      /** The session's subscribers, whose readers a shown or hidden viewer changes. */
      session: (sessionId: string) => ReadonlyMap<string, Subscriber> | undefined
    }
  ) {}

  /** Takes the viewer's word for the stream it opened, while the stream lasts. */
  watch(subscriber: Subscriber, onShown: ((set: (shown: boolean) => void) => void) | undefined) {
    onShown?.((shown) => this.set(subscriber, shown))
  }

  private set(subscriber: Subscriber, shown: boolean): void {
    if (subscriber.liveTextViewer === undefined || !this.deps.isActive(subscriber)) {
      return
    }
    if (subscriber.liveTextShown !== shown) {
      subscriber.liveTextShown = shown
      this.owed.delete(subscriber)
      noteLiveTextReadersChanged(this.deps.session(subscriber.sessionId))
      if (shown) {
        this.sendTail(subscriber, SHOWN_TAIL_ATTEMPTS)
      }
    }
  }

  private sendTail(subscriber: Subscriber, attempts: number): void {
    this.deps.enqueue(subscriber, async () => {
      const journal = this.deps.journal(subscriber.sessionId)
      if (!journal || !shownViewer(subscriber) || !this.deps.isActive(subscriber)) {
        return
      }
      // Behind a save, the catch-up already queued for it runs first, then this tries again.
      if (!subscriberAtHead(subscriber, journal)) {
        if (attempts > 1) {
          this.sendTail(subscriber, attempts - 1)
        } else {
          // Out of attempts while commits keep landing: owed, so a paused thought is not left stale.
          this.owed.add(subscriber)
        }
        return
      }
      this.owed.delete(subscriber)
      await this.deps.sendTail(subscriber, journal)
    })
  }

  /** Called as a catch-up is queued: a tail still owed follows it, one at a time. */
  followCatchUp(subscriber: Subscriber): void {
    if (!this.owed.has(subscriber) || this.owedQueued.has(subscriber)) {
      return
    }
    this.owedQueued.add(subscriber)
    this.deps.enqueue(subscriber, async () => {
      this.owedQueued.delete(subscriber)
      const journal = this.deps.journal(subscriber.sessionId)
      if (!journal || !this.owed.has(subscriber) || !shownViewer(subscriber)) {
        return
      }
      if (subscriberAtHead(subscriber, journal) && this.deps.isActive(subscriber)) {
        this.owed.delete(subscriber)
        await this.deps.sendTail(subscriber, journal)
      }
    })
  }
}

/** Whether an empty publication would let go of anything this reader was sent: a row awaiting
 *  its base is kept until its save, so a reader holding only those has nothing to deliver. */
export function letsGoOfLiveRows(subscriber: Subscriber): boolean {
  for (const itemId of subscriber.liveSent?.keys() ?? []) {
    if (subscriber.holdsTextBase?.(itemId) !== false) {
      return true
    }
  }
  return false
}

/** A row whose stream ended is saved whole, so what was last sent of it is let go. */
export function forgetEndedLiveRows(
  subscriber: Subscriber,
  live: readonly AgentJournalRenderItem[],
  within?: ReadonlySet<string> // a save's rows; outside one, a row awaiting its base is kept
) {
  const sent = subscriber.liveSent
  if (!sent || sent.size === 0) {
    return
  }
  const streaming = new Set(live.map((item) => item.itemId))
  for (const itemId of sent.keys()) {
    const waits = within === undefined && subscriber.holdsTextBase?.(itemId) === false
    if (!streaming.has(itemId) && within?.has(itemId) !== false && !waits) {
      sent.delete(itemId)
    }
  }
}

/** A batch ending a turn ends its replies, so their last sent rows are let go of; their append
 *  bases may have left the sender's bounded cache first, so a missing base can't tell. */
export function forgetEndedTurnRows(
  subscriber: Subscriber,
  event: AgentSessionSubscribeEvent
): void {
  const sent = subscriber.liveSent
  if (event.type !== 'batch' || !sent || sent.size === 0) {
    return
  }
  const ended = new Set(event.batch.items.filter(endsAgentSessionTurn).map((item) => item.itemId))
  if (ended.size === 0) {
    return
  }
  for (const [itemId, row] of sent) {
    const scope = row.source.turnScope
    if (scope?.kind === 'turn' && ended.has(scope.turnItemId)) {
      sent.delete(itemId)
    }
  }
}
