// The open item and the walk it steps through: the section it opened from. Stepping onto a Closed item not
// paged in yet reads the next page first; the current item stays up meanwhile, and a failed read keeps the
// place for Retry.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  botItemWalkDrop,
  botItemWalkExtend,
  botItemWalkIndex,
  botItemWalkOf,
  botItemWalkStep,
  type BotItemWalk
} from '../../../../../shared/bots/bot-item-walk'
import { botItemCursorPlace } from '../../../../../shared/bots/bot-item-merge'
import {
  ClosedPageCancelled,
  ClosedStep,
  type ClosedOpening,
  type ClosedSource
} from './bot-items-closed-pages'
import type { BotItemsShownList } from './use-bot-items-shown-list'

type Open = {
  uid: string
  /** Null when no section of the list it opened over holds it (a chat chip's item not loaded or filtered out). */
  walk: BotItemWalk | null
  opening?: ClosedOpening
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
  closedSources?: readonly ClosedSource[]
  loadMoreClosed: BotItemsShownList['loadMoreClosed']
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
  useLayoutEffect(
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
    const walk = botItemWalkOf(list.groups, list.closedTotal, uid)
    const opening =
      walk && walk.total > walk.uids.length
        ? {
            ends: new Map(
              list.closedSources?.map(({ key, read }) => [
                key,
                botItemCursorPlace(read?.nextClosedCursor)
              ])
            ),
            waiting: list.waitingClosed ?? new Set<string>()
          }
        : undefined
    settle({ uid, walk, opening, gone: false })
  }

  const moved = (from: Open, walk: BotItemWalk, to: string): Open => ({
    uid: to,
    opening: from.opening,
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
    const mine = ++generation.current
    const uid = current.uid
    setPending(true)
    setFailed(null)

    const advance = async (): Promise<void> => {
      const opening = current.opening
      if (!opening) {
        setPending(false)
        setFailed(direction)
        return
      }
      const pageStep = new ClosedStep(opening, list.closedSources ?? [])
      const loaded = list.groups.closed.filter((item) => pageStep.eligible.has(item.uid))
      let read = botItemWalkExtend(walk, loaded, list.closedEnded)
      let next = botItemWalkStep(read, uid, direction)
      let stalled = 0
      while (next?.kind === 'page') {
        if (!list.loadMoreClosed || stalled >= 2) {
          setPending(false)
          setFailed(direction)
          return
        }
        pageStep.advanced = false
        const page = await list.loadMoreClosed(pageStep)
        if (generation.current !== mine) {
          return
        }
        read = botItemWalkExtend(read, page.items, !page.more)
        next = botItemWalkStep(read, uid, direction)
        stalled = pageStep.advanced ? 0 : stalled + 1
      }
      generation.current++
      setPending(false)
      // A deletion while paging applies to the item as it stands when the page lands.
      setCurrent((latest) => {
        if (latest?.uid !== uid) {
          return latest
        }
        const updated = { ...latest, walk: read }
        return next?.kind === 'open' ? moved(updated, read, next.uid) : updated
      })
    }
    void advance().catch((error: unknown) => {
      if (generation.current !== mine) {
        return
      }
      setPending(false)
      if (!(error instanceof ClosedPageCancelled)) {
        console.warn('[bots] items: reading closed items for the next item failed', error)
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
