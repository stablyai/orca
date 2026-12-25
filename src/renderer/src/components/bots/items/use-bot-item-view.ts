// One item as its view shows it, read by uid (so any item opens, however old): the item, its newest
// Activity page with older pages on demand, and each change after appended, never re-read whole.
// It paints at once from the list's row or the last read of it, then reads what changed since.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { BotRef } from '@/lib/bot-hosts'
import {
  parseBotItemEventId,
  type BotItem,
  type BotItemEvent
} from '../../../../../shared/bots/bot-items'
import { botItemQuestionEvent } from '../../../../../shared/bots/bot-item-question-view'
import { mergeBotItemEvents } from '../../../../../shared/bots/bot-item-merge'
import {
  addBotItemViewReread,
  rereadBotItemViews
} from '../../../../../shared/bots/bot-item-view-rereads'
import { showBotItem, type BotItemShow } from './use-bot-items'

export type OwnerCheckResult = 'present' | 'deleted' | 'failed'
// A bot-scoped not_found can mean the item moved to another group member.
export const BotItemOwnerCheck = createContext<(() => Promise<OwnerCheckResult>) | null>(null)

export type BotItemViewRead = {
  item: BotItem | null
  events: BotItemEvent[]
  /** False while the item shows from its list row and its Activity is still being read. */
  eventsRead: boolean
  /** True once this view's own read has landed; a reopened item paints first from an older read. */
  refreshed: boolean
  /** Older events wait behind Show earlier. */
  hasEarlier: boolean
  failed: boolean
  /** The host has no such item any more; the last read, if any, stays up. */
  deleted: boolean
  loadEarlier: () => void
  retry: () => void
}

type Loaded = {
  item: BotItem
  events: BotItemEvent[]
  earlierCursor: string | null
  eventsRead: boolean
}

// The items shown last, so reopening one (Back, then the same row; a step back) paints at once.
const SHOWN_LIMIT = 20
const shown = new Map<string, Loaded>()

function keepShown(key: string, loaded: Loaded | null): void {
  shown.delete(key)
  if (!loaded?.eventsRead) {
    return
  }
  shown.set(key, loaded)
  const oldest = shown.keys().next().value
  if (shown.size > SHOWN_LIMIT && oldest !== undefined) {
    shown.delete(oldest)
  }
}

/** Hands an item's newest page, just read to find it, to the view about to open on it. A view kept
 *  from before stays: it may hold earlier pages, and reads what changed as it opens. */
export function seedBotItemView({ hostId, id }: BotRef, page: BotItemShow): void {
  const key = `${hostId}\0${id}\0${page.item.uid}`
  if (!shown.has(key)) {
    keepShown(key, loadedFrom(page))
  }
}

const loadedFrom = (page: BotItemShow): Loaded => ({
  item: page.item,
  events: page.events,
  earlierCursor: page.earlierCursor ?? null,
  eventsRead: true
})

/** Re-reads what changed on the item in each of its open views, as a host's change notice does. */
export function rereadBotItemView({ hostId, id }: BotRef, uid: string): void {
  rereadBotItemViews(`${hostId}\0${id}\0${uid}`)
}

/** `listed`: the item's list row, shown until the first read of its Activity lands. */
export function useBotItemView(bot: BotRef, uid: string, listed?: BotItem): BotItemViewRead {
  const checkOwner = useContext(BotItemOwnerCheck)
  const { hostId, id } = bot
  const key = `${hostId}\0${id}\0${uid}`
  const [loaded, setLoaded] = useState<Loaded | null>(
    () =>
      shown.get(key) ??
      (listed ? { item: listed, events: [], earlierCursor: null, eventsRead: false } : null)
  )
  const [failed, setFailed] = useState(false)
  const [earlierFailed, setEarlierFailed] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [refreshed, setRefreshed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // The activity and its cursors belong to the UID. Only the owner-specific read starts over.
  const [ownerId, setOwnerId] = useState(id)
  if (ownerId !== id) {
    setOwnerId(id)
    setFailed(false)
    setEarlierFailed(false)
    setDeleted(false)
    setRefreshed(false)
    if (loaded) {
      const item = listed
        ? withListed(loaded.item, listed)
        : { ...loaded.item, owner: { botId: id, name: null } }
      setLoaded({ ...loaded, item })
    }
  }
  const current = useRef({ hostId, id, uid, loaded })
  useLayoutEffect(() => {
    current.current = { hostId, id, uid, loaded }
    keepShown(key, deleted ? null : loaded)
    return () => {
      current.current.loaded = null
    }
  }, [hostId, id, uid, key, loaded, deleted])

  useEffect(() => {
    let live = true
    const ref = { hostId, id }
    // Only one read runs at a time; a change during it reads once more after.
    let running = false
    let again = false
    const read = async (): Promise<void> => {
      if (running) {
        again = true
        return
      }
      running = true
      try {
        const known = current.current.loaded
        if (!known?.eventsRead) {
          const page = await showBotItem(ref, uid, { newest: true })
          if (live) {
            setLoaded(loadedFrom(page))
          }
        } else {
          // Changes since: only the events after the newest one shown.
          let after = known.events.at(-1)?.id
          let item = known.item
          const added: BotItemEvent[] = []
          for (;;) {
            const page = await showBotItem(ref, uid, after ? { after } : { newest: true })
            item = page.item
            added.push(...page.events.filter((event) => event.id !== after))
            if (!page.nextCursor || !after) {
              break
            }
            after = page.nextCursor
          }
          if (live) {
            setLoaded((prev) => withChanges(prev, item, added))
          }
        }
        if (live) {
          setFailed(false)
          // Why: a change during this read is read next; until then this read may be stale.
          if (!again) {
            setRefreshed(true)
          }
        }
      } catch (error) {
        if (live && isItemGone(error)) {
          const result = checkOwner ? await checkOwner() : 'deleted'
          if (live) {
            setDeleted(result === 'deleted')
            setFailed(result === 'failed')
          }
        } else {
          console.warn('[bots] items: reading an item failed', error)
          if (live) {
            setFailed(true)
          }
        }
      }
      // After the catch, so no error skips it (no finally: the React Compiler can't take one).
      running = false
      if (again && live) {
        again = false
        void read()
      }
    }
    void read()
    // Automations too: a linked wait that ends or is cancelled leaves the header.
    const stop = onBotsChanged(() => void read(), hostId, {
      botId: id,
      kinds: ['items', 'workers', 'automations']
    })
    const stopReread = addBotItemViewReread(`${hostId}\0${id}\0${uid}`, () => void read())
    return () => {
      live = false
      stop()
      stopReread()
    }
  }, [hostId, id, uid, attempt, checkOwner])

  const retryAfterMove = useRef<(() => void) | null>(null)
  useEffect(() => {
    const retry = retryAfterMove.current
    retryAfterMove.current = null
    retry?.()
  }, [hostId, id, uid])

  const loadEarlier = useCallback(() => {
    const before = current.current.loaded?.earlierCursor
    if (!before) {
      return
    }
    retryAfterMove.current = null
    const stillCurrent = () => {
      const view = current.current
      return view.hostId === hostId && view.uid === uid && view.loaded?.earlierCursor === before
    }
    const read = async (owner: string): Promise<void> => {
      try {
        const page = await showBotItem({ hostId, id: owner }, uid, { newest: true, before })
        if (!stillCurrent()) {
          return
        }
        retryAfterMove.current = null
        setEarlierFailed(false)
        setLoaded((prev) =>
          prev?.earlierCursor === before
            ? {
                ...prev,
                events: mergeBotItemEvents(page.events, prev.events),
                earlierCursor: page.earlierCursor ?? null
              }
            : prev
        )
      } catch (error) {
        if (!stillCurrent()) {
          return
        }
        if (owner === id) {
          if (current.current.id !== id) {
            void read(current.current.id)
            return
          }
          // The old owner can reject before the new owner commits.
          retryAfterMove.current = () => {
            if (stillCurrent() && current.current.id !== id) {
              void read(current.current.id)
            }
          }
        }
        console.warn('[bots] items: reading earlier activity failed', error)
        setEarlierFailed(true)
      }
    }
    void read(id)
  }, [hostId, id, uid])

  const shownNow = useMemo(() => withListedQuestion(loaded, listed), [loaded, listed])
  return {
    item: shownNow?.item ?? null,
    events: shownNow?.events ?? NO_EVENTS,
    eventsRead: loaded?.eventsRead ?? false,
    refreshed,
    hasEarlier: Boolean(loaded?.earlierCursor),
    failed: (failed || earlierFailed) && !deleted,
    deleted,
    loadEarlier,
    retry: earlierFailed ? loadEarlier : () => setAttempt((value) => value + 1)
  }
}

const NO_EVENTS: BotItemEvent[] = []

/** The item with its newer list row's facts; a row leaves the long texts out. */
function withListed(item: BotItem, listed: BotItem): BotItem {
  const { description, doneMeans, closeNote } = item
  return { ...item, ...listed, description, doneMeans, closeNote }
}

/** What is read, plus the Needs you question a newer list row already holds: its card never waits
 *  for the item's own read, which replaces it. */
function withListedQuestion(loaded: Loaded | null, listed: BotItem | undefined): Loaded | null {
  const question = listed?.status === 'needs_you' ? listed.question : null
  // An older host leaves out when it was asked: its card waits for the read, never with a wrong time.
  if (!loaded || !listed || question?.at === undefined || question.partiallyAnswered) {
    return loaded
  }
  const isNewer =
    (parseBotItemEventId(listed.lastEventId) ?? 0) >
    (parseBotItemEventId(loaded.item.lastEventId) ?? 0)
  if (loaded.eventsRead && !isNewer) {
    return loaded
  }
  const events = loaded.events.some((event) => event.id === question.eventId)
    ? loaded.events
    : [...loaded.events, botItemQuestionEvent(listed, question)]
  return { ...loaded, item: { ...withListed(loaded.item, listed), waitingAsk: undefined }, events }
}

/** A re-read that changed nothing keeps the shown state, so the open item doesn't redraw. */
function withChanges(prev: Loaded | null, item: BotItem, added: BotItemEvent[]): Loaded | null {
  if (!prev) {
    return prev
  }
  const events = added.length > 0 ? mergeBotItemEvents(prev.events, added) : prev.events
  const sameItem = JSON.stringify(item) === JSON.stringify(prev.item)
  if (sameItem && events.length === prev.events.length) {
    return prev
  }
  return { ...prev, item: sameItem ? prev.item : item, events }
}

function isItemGone(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code === 'not_found'
}
