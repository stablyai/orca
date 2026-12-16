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
import type { BotItemsClosedPage, BotItemsShownList } from './use-bot-items-shown-list'

type Open = {
  uid: string
  /** Null when no section of the list it opened over holds it (a chat chip's item not loaded or filtered out). */
  walk: BotItemWalk | null
  waitingClosed?: Set<string>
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
export type BotItemWalkList = Pick<BotItemsShownList, 'groups' | 'closedTotal' | 'closedEnded'> & {
  /** Loaded group rows awaiting another member's page to settle their order. */
  waitingClosed?: ReadonlySet<string>
  pendingClosed?: BotItemsShownList['pendingClosed']
  loadMoreClosed: ((waitingClosed?: Set<string>) => Promise<BotItemsClosedPage>) | null
}

export function useBotItemWalk(list: BotItemWalkList, botKey: string): BotItemWalkState {
  const [current, setCurrent] = useState<Open | null>(() => {
    const kept = openByBot.get(botKey)
    return kept ? { ...kept, restored: true } : null
  })
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<1 | -1 | null>(null)
  // A page read that lands after Back or another open is dropped.
  const generation = useRef(0)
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
    const walk = botItemWalkOf(list.groups, list.closedTotal, uid)
    const waitingClosed =
      walk && walk.total > walk.uids.length ? new Set(list.waitingClosed) : undefined
    if (waitingClosed) {
      // Show more can land after open. Only its older rows belong to this walk.
      for (const page of list.pendingClosed?.() ?? []) {
        void page.then(
          ({ items }) => items.forEach((item) => waitingClosed.add(item.uid)),
          () => {} // The caller handles the failed read.
        )
      }
    }
    settle({ uid, walk, waitingClosed, gone: false })
  }

  const moved = (from: Open, walk: BotItemWalk, to: string): Open => ({
    uid: to,
    waitingClosed: from.waitingClosed,
    walk: from.gone ? botItemWalkDrop(walk, from.uid) : walk,
    gone: false
  })

  const step = (direction: 1 | -1): void => {
    if (!current?.walk || pending) {
      return
    }
    const first = botItemWalkStep(current.walk, current.uid, direction)
    if (!first) {
      return
    }
    if (first.kind === 'open') {
      settle(moved(current, current.walk, first.uid))
      return
    }
    const walk = current.walk
    const loadMore = list.loadMoreClosed
    if (!loadMore && !list.closedEnded) {
      // A refresh is re-reading the list's pages. Retry once it finishes.
      setFailed(direction)
      return
    }
    const mine = ++generation.current
    const uid = current.uid
    setPending(true)
    setFailed(null)
    const waitingClosed = current.waitingClosed ?? new Set<string>()
    const loaded = waitingClosed.size
      ? list.groups.closed.filter((item) => waitingClosed.has(item.uid))
      : []
    const pageRead =
      loadMore && loaded.length === 0
        ? loadMore(waitingClosed)
        : Promise.resolve({ items: loaded, more: !list.closedEnded })
    pageRead
      .then((page) => {
        if (generation.current !== mine) {
          return
        }
        generation.current++
        setPending(false)
        page.items.forEach((item) => waitingClosed.delete(item.uid))
        const read = botItemWalkExtend(walk, page.items, !page.more)
        const next = botItemWalkStep(read, uid, direction)
        // Lands on the open item as it is now, not as the step saw it: a deletion while the page read
        // (markGone) either marked it gone, so the move drops it, or closed it, so nothing reopens.
        setCurrent((latest) => {
          if (latest?.uid !== uid) {
            return latest
          }
          const updated = {
            ...latest,
            walk: read,
            waitingClosed: page.more ? waitingClosed : undefined
          }
          return next?.kind === 'open' ? moved(updated, read, next.uid) : updated
        })
      })
      .catch((error: unknown) => {
        console.warn('[bots] items: reading closed items for the next item failed', error)
        if (generation.current === mine) {
          setPending(false)
          // A failed peer may leave with the last cursor before Retry.
          setCurrent((latest) => (latest?.uid === uid ? { ...latest, waitingClosed } : latest))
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
      settle(null)
      return left
    }
  }
}
