// One item as its view shows it, read by uid (so any item opens, however old): the item, its newest
// Activity page with older pages on demand, and each change after appended, never re-read whole.
// It paints at once from the list's row or the last read of it, then reads what changed since.
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { isRuntimeScopeForbiddenError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotChangeScope } from '../../../../../shared/bots/core/bot-change-scope'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { botItemRefreshCursor } from '../../../../../shared/bots/items/bot-item-schema'
import { mergeBotItemEvents } from '../../../../../shared/bots/items/bot-item-merge'
import { shouldReadBotItemOnNotice } from '../../../../../shared/bots/items/bot-items-notice-parts'
import {
  addBotItemViewReread,
  rereadBotItemViews
} from '../../../../../shared/bots/items/bot-item-view-rereads'
import {
  classifyBotItemShowError,
  createBotItemViewScheduler,
  isBotItemGone,
  recordBotItemShow,
  withBotItemViewChanges
} from './bot-item-view-scheduler'
import { botErrorMessage } from '../core/bot-presentation'
import { BotItemOwnerCheck } from './bot-item-owner-check'
import { showBotItem, type BotItemShow } from './list/use-bot-items'

export type BotItemViewRead = {
  item: BotItem | null
  events: BotItemEvent[]
  /** False while the item shows from its list row and its Activity is still being read. */
  eventsRead: boolean
  /** True once this view's own read has landed; a reopened item paints first from an older read. */
  refreshed: boolean
  /** Older events wait behind Show earlier. */
  hasEarlier: boolean
  /** The last ask for older events failed; they still wait. */
  earlierFailed?: boolean
  /** Why, in the user's language. */
  earlierFailedReason?: string
  /** Older events are being read; a failure before stays up until this read lands. */
  loadingEarlier?: boolean
  /** The latest read failed; `item`, if any, is the last good read. */
  failed: boolean
  failedReason?: string
  /** `retry` is reading again; the failure stays up until it lands. */
  retrying?: boolean
  /** The host has no such item any more; the last read, if any, stays up. */
  deleted: boolean
  /** The host refused access to the item. */
  forbidden?: boolean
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
  const [failedReason, setFailedReason] = useState<string>()
  const [retrying, setRetrying] = useState(false)
  const [earlierFailed, setEarlierFailed] = useState(false)
  const [earlierFailedReason, setEarlierFailedReason] = useState<string>()
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [forbidden, setForbidden] = useState(false)
  const [refreshed, setRefreshed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // The activity and its cursors belong to the UID. Only the owner-specific read starts over.
  const [ownerId, setOwnerId] = useState(id)
  if (ownerId !== id) {
    setOwnerId(id)
    setFailed(false)
    setEarlierFailed(false)
    setDeleted(false)
    setForbidden(false)
    setRefreshed(false)
    if (loaded) {
      // `lastEventId` stays with the activity on screen: the row may know of newer, still unread events.
      const { description, doneMeans, closeNote, lastEventId } = loaded.item
      const item = listed
        ? { ...loaded.item, ...listed, description, doneMeans, closeNote, lastEventId }
        : { ...loaded.item, owner: { botId: id, name: null } }
      setLoaded({ ...loaded, item })
    }
  }
  const current = useRef({ hostId, id, uid, loaded })
  useLayoutEffect(() => {
    current.current = { hostId, id, uid, loaded }
    keepShown(key, deleted || forbidden ? null : loaded)
    return () => {
      current.current.loaded = null
    }
  }, [hostId, id, uid, key, loaded, deleted, forbidden])

  useEffect(() => {
    let live = true
    const ref = { hostId, id }
    let lastReadFailed = false
    let loadedLinks: { hasDispatchLinks: boolean; hasAutomationLinks: boolean } | null = null
    const scheduler = createBotItemViewScheduler(async () => {
      loadedLinks = null
      try {
        const known = current.current.loaded
        let item: BotItem
        let workersTimedOut = false
        if (!known?.eventsRead) {
          const page = await showBotItem(ref, uid, { newest: true })
          item = page.item
          workersTimedOut = page.workersTimedOut === true
          if (live) {
            setLoaded(loadedFrom(page))
          }
        } else {
          // Changes since: only the events after the newest one shown; pages 2+ skip item & link joins.
          let after = known.events.at(-1)?.id
          item = known.item
          const added: BotItemEvent[] = []
          let eventsOnly = false
          for (let remainingItemRefreshes = 3; live;) {
            const page =
              after && eventsOnly
                ? await showBotItem(ref, uid, { after, eventsOnly: true })
                : await showBotItem(ref, uid, after ? { after } : { newest: true })
            item = page.item ?? item
            if (!eventsOnly) {
              workersTimedOut = page.workersTimedOut === true
            }
            added.push(...page.events.filter((event) => event.id !== after))
            if (after && page.nextCursor) {
              after = page.nextCursor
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
            setLoaded((prev) => withBotItemViewChanges(prev, item, added))
          }
        }
        if (live) {
          loadedLinks = {
            hasDispatchLinks: item.links.some((link) => link.kind === 'dispatch'),
            hasAutomationLinks: item.links.some((link) => link.kind === 'automation')
          }
          lastReadFailed = false
          recordBotItemShow(
            hostId,
            workersTimedOut ? 'bot_item_show_worker_deadline' : 'bot_item_show_ok'
          )
          setFailed(false)
          setForbidden(false)
          // Why: a change during this read is read next; until then this read may be stale.
          if (!scheduler.isAgainQueued()) {
            setRefreshed(true)
          }
        }
      } catch (error) {
        if (live) {
          lastReadFailed = true
          recordBotItemShow(hostId, classifyBotItemShowError(error))
          // Gone, it shows as failed only when the owner check failed, which "not found" doesn't explain.
          setFailedReason(isBotItemGone(error) ? undefined : botErrorMessage(error))
        }
        if (live && isRuntimeScopeForbiddenError(error)) {
          setForbidden(true)
          setDeleted(false)
          setFailed(false)
        } else if (live && isBotItemGone(error)) {
          const result = checkOwner ? await checkOwner() : 'deleted'
          if (live) {
            setDeleted(result === 'deleted')
            setForbidden(result === 'forbidden')
            setFailed(result === 'failed')
          }
        } else {
          console.warn('[bots] items: reading an item failed', error)
          if (live) {
            setFailed(true)
          }
        }
      }
      if (live) {
        setRetrying(false)
      }
    })
    scheduler.schedule(true)
    const onChanged = (_host: unknown, scope: BotChangeScope | undefined): void => {
      if (lastReadFailed || shouldReadBotItemOnNotice(scope, id, uid, loadedLinks)) {
        scheduler.schedule(false)
      }
    }
    // Automations too: a linked wait that ends or is cancelled leaves the header.
    const stop = onBotsChanged(onChanged, hostId, {
      botId: id,
      kinds: ['items', 'workers', 'automations']
    })
    const stopReread = addBotItemViewReread(`${hostId}\0${id}\0${uid}`, () =>
      scheduler.schedule(true)
    )
    return () => {
      live = false
      scheduler.dispose()
      stop()
      stopReread()
    }
  }, [hostId, id, uid, attempt, checkOwner])

  const earlierSeq = useRef(0)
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
    const seq = ++earlierSeq.current
    retryAfterMove.current = null
    const stillCurrent = () => {
      const view = current.current
      return (
        earlierSeq.current === seq &&
        view.hostId === hostId &&
        view.uid === uid &&
        view.loaded?.earlierCursor === before
      )
    }
    const read = async (owner: string): Promise<void> => {
      setLoadingEarlier(true)
      try {
        const page = await showBotItem({ hostId, id: owner }, uid, {
          newest: true,
          before,
          eventsOnly: true
        })
        if (!stillCurrent()) {
          return
        }
        recordBotItemShow(hostId, 'bot_item_show_ok')
        retryAfterMove.current = null
        setEarlierFailed(false)
        setLoadingEarlier(false)
        setLoaded((prev) =>
          prev?.earlierCursor === before
            ? {
                ...prev,
                events:
                  page.events.length > 0
                    ? mergeBotItemEvents(page.events, prev.events)
                    : prev.events,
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
        recordBotItemShow(hostId, classifyBotItemShowError(error))
        console.warn('[bots] items: reading earlier activity failed', error)
        setEarlierFailed(true)
        setEarlierFailedReason(botErrorMessage(error))
        setLoadingEarlier(false)
      }
    }
    void read(id)
  }, [hostId, id, uid])

  return {
    item: loaded?.item ?? null,
    events: loaded?.events ?? [],
    eventsRead: loaded?.eventsRead ?? false,
    refreshed,
    hasEarlier: Boolean(loaded?.earlierCursor),
    earlierFailed: earlierFailed && !deleted,
    earlierFailedReason,
    loadingEarlier,
    failed: (failed || forbidden) && !deleted,
    failedReason,
    retrying,
    deleted,
    forbidden,
    loadEarlier,
    retry: () => {
      setRetrying(true)
      setAttempt((value) => value + 1)
    }
  }
}
