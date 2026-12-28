// One item as its page shows it, read by uid (so any item opens, however old): the item, its newest
// Activity page with older pages on demand, and each change after appended, never re-read whole. Re-read
// with the route's other reads.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/items/bot-items'
import {
  botItemRefreshCursor,
  type BotItemShowRead
} from '../../../../src/shared/bots/items/bot-item-schema'
import { mergeBotItemEvents } from '../../../../src/shared/bots/items/bot-item-merge'
import { addBotItemViewReread } from '../../../../src/shared/bots/items/bot-item-view-rereads'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { readBotItem, readBotItemEvents } from './bot-item-operations'

export type PhoneBotItemView = {
  item: BotItem | null
  events: BotItemEvent[]
  hasEarlier: boolean
  /** The last ask for older events failed; they still wait. */
  earlierFailed: boolean
  /** Older events are being read; a failure before stays up until this read lands. */
  loadingEarlier: boolean
  /** The latest read failed; `item` is the last good read, if any. */
  failed: boolean
  /** The host doesn't have this item. */
  notFound: boolean
  loadEarlier: () => void
  retry: () => void
}

type Loaded = {
  uid: string
  item: BotItem
  events: BotItemEvent[]
  earlierCursor: string | null
  earlierFailed: boolean
  loadingEarlier: boolean
}

const loadedFrom = (uid: string, page: BotItemShowRead): Loaded => ({
  uid,
  item: page.item,
  events: page.events,
  earlierCursor: page.earlierCursor ?? null,
  earlierFailed: false,
  loadingEarlier: false
})

let seed: { itemKey: string; page: BotItemShowRead } | null = null

/** Hands an item's newest page, just read to find it, to the one view about to open on it, which
 *  shows it at once and reads what changed since. */
export function seedPhoneBotItemView(itemKey: string, page: BotItemShowRead): void {
  seed = { itemKey, page }
}

export function usePhoneBotItemView({
  client,
  itemKey,
  uid,
  reads
}: {
  client: RpcClient | null
  /** One item on one host, which `rereadBotItemViews` re-reads by. */
  itemKey: string
  uid: string
  reads: number
}): PhoneBotItemView {
  const [loaded, setLoaded] = useState<Loaded | null>(() =>
    seed?.itemKey === itemKey ? loadedFrom(uid, seed.page) : null
  )
  const [failure, setFailure] = useState<{ uid: string; notFound: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const current = useRef<Loaded | null>(null)
  // Every render, so a seed for the item already open is dropped too, never shown on a later open.
  useEffect(() => {
    if (seed?.itemKey === itemKey) {
      seed = null
    }
  })
  useLayoutEffect(() => {
    current.current = loaded?.uid === uid ? loaded : null
  }, [loaded, uid])

  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void (async () => {
      const known = current.current
      if (!known) {
        const page = await readBotItem(client, uid, { newest: true })
        if (!live) {
          return
        }
        if (page.kind === 'read') {
          setLoaded(loadedFrom(uid, page.value))
          setFailure(null)
        } else {
          setFailure({ uid, notFound: page.notFound })
        }
        return
      }
      // Changes since: only the events after the newest one shown; pages 2+ skip item & link joins.
      let after = known.events.at(-1)?.id
      let item = known.item
      const added: BotItemEvent[] = []
      let eventsOnly = false
      for (let remainingItemRefreshes = 3; live;) {
        const page =
          after && eventsOnly
            ? await readBotItemEvents(client, uid, { after })
            : await readBotItem(client, uid, after ? { after } : { newest: true })
        if (page.kind !== 'read') {
          if (live) {
            setFailure({ uid, notFound: page.notFound })
          }
          return
        }
        item = page.value.item ?? item
        added.push(...page.value.events.filter((event) => event.id !== after))
        if (after && page.value.nextCursor) {
          after = page.value.nextCursor
          eventsOnly = true
          continue
        }
        const cursor = eventsOnly && botItemRefreshCursor(item, added)
        if (!cursor || remainingItemRefreshes === 0) {
          break
        }
        after = cursor
        eventsOnly = false
        remainingItemRefreshes -= 1
      }
      if (live) {
        setLoaded((prev) =>
          prev?.uid === uid
            ? {
                ...prev,
                item,
                events: added.length > 0 ? mergeBotItemEvents(prev.events, added) : prev.events
              }
            : prev
        )
        setFailure(null)
      }
    })()
    return () => {
      live = false
    }
  }, [client, uid, reads, attempt])
  useEffect(() => addBotItemViewReread(itemKey, () => setAttempt((value) => value + 1)), [itemKey])

  const earlierSeq = useRef(0)
  const loadEarlier = useCallback(() => {
    const before = current.current?.earlierCursor
    if (!client || !before) {
      return
    }
    const seq = ++earlierSeq.current
    setLoaded((prev) =>
      prev?.uid === uid && prev.earlierCursor === before ? { ...prev, loadingEarlier: true } : prev
    )
    void readBotItemEvents(client, uid, { newest: true, before }).then((page) => {
      if (earlierSeq.current !== seq) {
        return
      }
      if (page.kind !== 'read') {
        // Only while the view is still on this item and cursor: a later page owns its own failure.
        setLoaded((prev) =>
          prev?.uid === uid && prev.earlierCursor === before
            ? { ...prev, earlierFailed: true, loadingEarlier: false }
            : prev
        )
        return
      }
      // A page asked for from a cursor the view has since moved past (a second ask, or a retry) is stale.
      setLoaded((prev) =>
        prev?.uid === uid && prev.earlierCursor === before
          ? {
              ...prev,
              events:
                page.value.events.length > 0
                  ? mergeBotItemEvents(page.value.events, prev.events)
                  : prev.events,
              earlierCursor: page.value.earlierCursor ?? null,
              earlierFailed: false,
              loadingEarlier: false
            }
          : prev
      )
    })
  }, [client, uid])

  const own = loaded?.uid === uid ? loaded : null
  // The waiting question is read even when older than the loaded page (later comments can push it
  // back): earlier pages load until it shows.
  const waitingOn = own ? (own.item.waitingAsk ?? own.item.question?.eventId) : undefined
  const waitingUnread =
    waitingOn !== undefined && !own?.events.some((event) => event.id === waitingOn)
  const earlierCursor = own?.earlierCursor ?? null
  useEffect(() => {
    if (waitingUnread && earlierCursor) {
      loadEarlier()
    }
    // A retry reads again from the newest page, so it starts paging back again too.
  }, [waitingUnread, earlierCursor, loadEarlier, attempt])
  const failed = failure?.uid === uid ? failure : null
  return {
    item: own?.item ?? null,
    events: own?.events ?? [],
    hasEarlier: Boolean(own?.earlierCursor),
    earlierFailed: own?.earlierFailed ?? false,
    loadingEarlier: own?.loadingEarlier ?? false,
    failed: failed !== null,
    notFound: failed?.notFound === true && own === null,
    loadEarlier,
    retry: () => setAttempt((value) => value + 1)
  }
}
