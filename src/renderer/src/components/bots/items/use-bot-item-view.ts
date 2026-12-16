// One item as its view shows it, read by uid (so any item opens, however old): the item, its newest
// Activity page with older pages on demand, and each change after appended, never re-read whole.
// It paints at once from the list's row or the last read of it, then reads what changed since.
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { findGroupItemOwner, type BotItemViewGroup } from '../bot-group-item-owner'
import { botRefKey, isSameBot, type BotRef } from '@/lib/bot-hosts'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { mergeBotItemEvents } from '../../../../../shared/bots/bot-item-merge'
import {
  addBotItemViewReread,
  rereadBotItemViews
} from '../../../../../shared/bots/bot-item-view-rereads'
import { showBotItem, type BotItemShow } from './use-bot-items'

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

/** Re-reads what changed on the item in each of its open views, as a host's change notice does. */
export function rereadBotItemView({ hostId, id }: BotRef, uid: string): void {
  rereadBotItemViews(`${hostId}\0${id}\0${uid}`)
}

/** `listed`: the item's list row, shown until the first read of its Activity lands. */
export function useBotItemView(
  bot: BotRef,
  uid: string,
  listed?: BotItem,
  group?: BotItemViewGroup,
  onGone?: (uid: string, gone: boolean) => void
): BotItemViewRead {
  const membershipKey = group ? JSON.stringify(group.members.map(botRefKey).sort()) : null
  const currentGroup = useEffectEvent(() => ({ group, membershipKey }))
  const { hostId, id } = bot
  const key = `${hostId}\0${id}\0${uid}`
  const [loaded, setLoaded] = useState<Loaded | null>(
    () =>
      shown.get(key) ??
      (listed ? { item: listed, events: [], earlierCursor: null, eventsRead: false } : null)
  )
  const [failed, setFailed] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [refreshed, setRefreshed] = useState(false)
  const reportGone = useEffectEvent((gone: boolean) => onGone?.(uid, gone))
  useEffect(() => {
    if (deleted || refreshed) {
      reportGone(deleted)
    }
  }, [deleted, refreshed])
  const [attempt, setAttempt] = useState(0)
  const current = useRef<Loaded | null>(null)
  useLayoutEffect(() => {
    current.current = loaded
    keepShown(key, deleted ? null : loaded)
  }, [key, loaded, deleted])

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
        const known = current.current
        if (!known?.eventsRead) {
          const page = await showBotItem(ref, uid, { newest: true })
          if (live) {
            setLoaded(loadedPage(page))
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
          setDeleted(false)
          // Why: a change during this read is read next; until then this read may be stale.
          if (!again) {
            setRefreshed(true)
          }
        }
      } catch (error) {
        if (live && isItemGone(error)) {
          const members = currentGroup().group?.members
          const owner = members
            ? await findGroupItemOwner(members, uid).catch(() => undefined)
            : null
          const latest = currentGroup()
          if (live && !again && latest.membershipKey === membershipKey) {
            if (owner === undefined) {
              setFailed(true)
            } else if (owner === null) {
              setDeleted(true)
            } else if (owner === 'outside-group') {
              latest.group?.onOutsideGroup()
            } else if (isSameBot(ref, owner.bot)) {
              setLoaded(loadedPage(owner))
              setFailed(false)
              setDeleted(false)
              setRefreshed(true)
            } else {
              latest.group?.onResolved(owner)
            }
          }
        } else if (live) {
          console.warn('[bots] items: reading an item failed', error)
          setFailed(true)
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
  }, [hostId, id, uid, attempt, membershipKey])

  // The question, draft recovery and Show earlier can all request the same page.
  const readingEarlier = useRef<string | null>(null)
  const loadEarlier = useCallback(() => {
    const before = current.current?.earlierCursor
    if (!before || readingEarlier.current === before) {
      return
    }
    readingEarlier.current = before
    void showBotItem({ hostId, id }, uid, { newest: true, before })
      .then((page) =>
        setLoaded((prev) =>
          prev?.earlierCursor === before
            ? {
                ...prev,
                events: mergeBotItemEvents(page.events, prev.events),
                earlierCursor: page.earlierCursor ?? null
              }
            : prev
        )
      )
      .catch((error: unknown) => {
        console.warn('[bots] items: reading earlier activity failed', error)
        setFailed(true)
      })
      .finally(() => {
        if (readingEarlier.current === before) {
          readingEarlier.current = null
        }
      })
  }, [hostId, id, uid])

  return {
    item: loaded?.item ?? null,
    events: loaded?.events ?? [],
    eventsRead: loaded?.eventsRead ?? false,
    refreshed,
    hasEarlier: Boolean(loaded?.earlierCursor),
    failed: failed && !deleted,
    deleted,
    loadEarlier,
    retry: () => setAttempt((value) => value + 1)
  }
}

function loadedPage(page: BotItemShow): Loaded {
  return {
    item: page.item,
    events: page.events,
    earlierCursor: page.earlierCursor ?? null,
    eventsRead: true
  }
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
