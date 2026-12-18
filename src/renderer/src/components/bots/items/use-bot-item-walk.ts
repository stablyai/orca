// The open item and the walk it steps through: the section it opened from. Stepping onto a Closed item not
// paged in yet reads the next page first; the current item stays up meanwhile, and a failed read keeps the
// place for Retry.
import { useEffect, useRef, useState } from 'react'
import {
  botItemWalkDrop,
  botItemWalkExtend,
  botItemWalkIndex,
  botItemWalkOf,
  botItemWalkStep,
  type BotItemWalk
} from '../../../../../shared/bots/bot-item-walk'
import { botItemCursorPlace, botItemReaches } from '../../../../../shared/bots/bot-item-merge'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import type { GroupClosedPaging, GroupClosedWalk } from '../bot-group-closed-page-load'
import type { BotItemsClosedPage, BotItemsShownList } from './use-bot-items-shown-list'

type Open = {
  uid: string
  /** Null when no section of the list it opened over holds it (a chat chip's item not loaded or filtered out). */
  walk: BotItemWalk | null
  closedWalk?: GroupClosedWalk
  singleClosed?: ReturnType<typeof captureSingleClosed>
  /** Deleted while open: it leaves the walk once stepped away from. */
  gone: boolean
  /** Reopened from memory as the panel remounted: gone, it falls back to the list. */
  restored?: true
}

// Each bot's open item for the app session, like the panel's settings place: a workspace switch
// unmounts the panel, and coming back reopens it.
const openByBot = new Map<string, Open>()

export type BotItemWalkState = {
  uid: string | null
  /** 1-based place and total, or null without a walk. */
  place: { index: number; total: number } | null
  /** A Closed page is being read for a step. */
  pending: boolean
  /** The last step's page read failed. */
  failed: boolean
  canStep: (direction: 1 | -1) => boolean
  open: (uid: string) => void
  step: (direction: 1 | -1) => void
  retry: () => void
  markGone: (uid: string) => void
  /** Closes the item; returns what it left, for Back's focus. */
  close: () => { uid: string; walk: BotItemWalk | null } | null
}

/** What a walk reads of its list: one bot's, or a group's merged. */
export type BotItemWalkList = Pick<
  BotItemsShownList,
  'groups' | 'closedTotal' | 'loadMoreClosed' | 'closedEnded'
> & {
  closedWalk?: GroupClosedPaging['closedWalk']
  read?: Pick<BotItemsListRead, 'nextClosedCursor'> | null
  /** Another list is about to replace this one: an item opened from it goes on reading its pages. */
  held?: true
}

/** Only the loaded rows, for a list that can read no more of its own pages: Next ends at the last one. */
export function loadedBotItemWalkList(groups: BotItemWalkList['groups']): BotItemWalkList {
  return {
    groups,
    closedTotal: groups.closed.length,
    loadMoreClosed: null,
    closedEnded: true
  }
}

function captureSingleClosed({ groups, read }: BotItemWalkList) {
  let boundary = botItemCursorPlace(read?.nextClosedCursor)
  if (!boundary) {
    // Without a host cursor, use the oldest loaded row across both columns.
    for (const item of groups.closed) {
      if (!boundary || !botItemReaches(item, boundary)) {
        boundary = { at: item.lastActivityAt, number: item.number }
      }
    }
  }
  return { boundary, uids: new Set(groups.closed.map((item) => item.uid)) }
}

async function readWalkPage(
  walk: BotItemWalk,
  load: () => Promise<BotItemsClosedPage>,
  current: () => boolean
): Promise<BotItemWalk> {
  // A whole Closed page can belong to the other board column.
  const seen = new Set(walk.uids)
  while (current()) {
    const page = await load()
    const read = botItemWalkExtend(walk, page.items, !page.more)
    if (!walk.closedStatus || read !== walk || !page.more) {
      return read
    }
    const before = seen.size
    for (const item of page.items) {
      seen.add(item.uid)
    }
    if (seen.size === before) {
      throw new Error('closed_page_did_not_advance')
    }
  }
  return walk
}

export function useBotItemWalk(
  list: BotItemWalkList,
  botKey: string,
  boardCounts?: BotItemsListRead['counts']
): BotItemWalkState {
  const [current, setCurrent] = useState<Open | null>(() => {
    const kept = openByBot.get(botKey)
    return kept ? { ...kept, restored: true } : null
  })
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<1 | -1 | null>(null)
  // A page read that lands after Back or another open is dropped.
  const generation = useRef(0)
  // Not kept in `openByBot`: a remounted panel shows the default list again.
  const heldList = useRef<BotItemWalkList | null>(null)
  useEffect(
    () => () => {
      generation.current++
    },
    []
  )
  useEffect(() => {
    if (current) {
      openByBot.set(botKey, current)
    } else {
      openByBot.delete(botKey)
    }
  }, [botKey, current])

  const settle = (next: Open | null): void => {
    generation.current++
    setCurrent(next)
    setPending(false)
    setFailed(null)
  }

  const open = (uid: string): void => {
    heldList.current = list.held ? list : null
    // A held scope with a closed reader can only walk its loaded cards.
    const counts = boardCounts && list.closedEnded ? {} : boardCounts
    const walk = botItemWalkOf(list.groups, list.closedTotal, uid, counts)
    const paged = walk && walk.total > walk.uids.length
    const closedWalk = paged ? list.closedWalk?.capture(walk.closedStatus) : undefined
    const singleClosed =
      paged && walk.closedStatus && !closedWalk && !list.closedEnded
        ? captureSingleClosed(list)
        : undefined
    settle({ uid, walk, closedWalk, singleClosed, gone: false })
  }

  const moved = (from: Open, walk: BotItemWalk, to: string): Open => ({
    uid: to,
    closedWalk: from.closedWalk,
    singleClosed: from.singleClosed,
    walk: from.gone ? botItemWalkDrop(walk, from.uid) : walk,
    gone: false
  })

  const step = (direction: 1 | -1): void => {
    if (!current?.walk || pending) {
      return
    }
    const { walk, singleClosed } = current
    const first = botItemWalkStep(walk, current.uid, direction)
    if (!first) {
      return
    }
    if (first.kind === 'open') {
      settle(moved(current, walk, first.uid))
      return
    }
    const from = heldList.current ?? list
    // Show more may have landed between opening this card and stepping past the loaded end.
    if (singleClosed) {
      const { boundary, uids } = singleClosed
      const arrived = from.groups.closed.filter(
        (item) => !uids.has(item.uid) && boundary && !botItemReaches(item, boundary)
      )
      const read = botItemWalkExtend(walk, arrived, from.closedEnded)
      const next = botItemWalkStep(read, current.uid, direction)
      if (next?.kind === 'open') {
        settle(moved(current, read, next.uid))
        return
      }
    }
    const bounds = current.closedWalk
    const paging = from.closedWalk
    const loadMore = bounds && paging ? () => paging.load(bounds, walk.uids) : from.loadMoreClosed
    if (!loadMore) {
      // No page left: the count was more than the host holds. Otherwise a refresh is re-reading the
      // list's pages; Retry steps again once it's done.
      if (from.closedEnded) {
        const uid = current.uid
        setCurrent((latest) =>
          latest?.uid === uid ? { ...latest, walk: botItemWalkExtend(walk, [], true) } : latest
        )
      } else {
        setFailed(direction)
      }
      return
    }
    const mine = ++generation.current
    const uid = current.uid
    setPending(true)
    setFailed(null)
    readWalkPage(walk, loadMore, () => generation.current === mine)
      .then((read) => {
        if (generation.current !== mine) {
          return
        }
        generation.current++
        setPending(false)
        const next = botItemWalkStep(read, uid, direction)
        // Lands on the open item as it is now, not as the step saw it: a deletion while the page read
        // (markGone) either marked it gone, so the move drops it, or closed it, so nothing reopens.
        setCurrent((latest) => {
          if (latest?.uid !== uid) {
            return latest
          }
          return next?.kind === 'open' ? moved(latest, read, next.uid) : { ...latest, walk: read }
        })
      })
      .catch((error: unknown) => {
        console.warn('[bots] items: reading closed items for the next item failed', error)
        if (generation.current === mine) {
          setPending(false)
          setFailed(direction)
        }
      })
  }

  const index = current?.walk ? botItemWalkIndex(current.walk, current.uid) : null
  return {
    uid: current?.uid ?? null,
    place: current?.walk && index !== null ? { index: index + 1, total: current.walk.total } : null,
    pending,
    failed: failed !== null,
    canStep: (direction) =>
      !pending &&
      current?.walk != null &&
      botItemWalkStep(current.walk, current.uid, direction) !== null,
    open,
    step,
    retry: () => {
      if (failed !== null) {
        step(failed)
      }
    },
    // A functional update, like a step's page landing: the two apply in order over one state, whichever
    // comes first.
    markGone: (uid) =>
      setCurrent((prev) =>
        prev?.uid !== uid ? prev : prev.restored ? null : prev.gone ? prev : { ...prev, gone: true }
      ),
    close: () => {
      const left = current ? { uid: current.uid, walk: current.walk } : null
      heldList.current = null
      settle(null)
      return left
    }
  }
}
