// The open item and the walk it steps through: the section it opened from. Stepping onto a Closed item not
// paged in yet reads the next page first; the current item stays up meanwhile, and a failed read keeps the
// place for Retry.
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  botItemWalkDrop,
  botItemWalkExtend,
  botItemWalkIndex,
  botItemWalkOf,
  botItemWalkStep,
  type BotItemWalk
} from '../../../../../shared/bots/bot-item-walk'
import type { GroupClosedPaging, GroupClosedWalk } from '../bot-group-closed-page-load'
import { useWalkColdPersistence, type BotItemRestoreResult } from './bot-item-cold-restore'
import {
  hydrateWalkEntry,
  isGroupWalkKey,
  OPEN_BOT_ITEM_STORAGE_KEY,
  storedOpenOf,
  writeStoredOpenItem,
  type ColdRestorePhase,
  type ColdRestoreState,
  type StoredOpenItem
} from './bot-item-open-storage'
import type { BotItemsShownList } from './use-bot-items-shown-list'

export { OPEN_BOT_ITEM_STORAGE_KEY, type BotItemRestoreResult, type ColdRestorePhase }

type Open = {
  uid: string
  ownerKey?: string
  /** Null when no section of the list it opened over holds it (a chat chip's item not loaded or filtered out). */
  walk: BotItemWalk | null
  closedWalk?: GroupClosedWalk
  /** Deleted while open: it leaves the walk once stepped away from. */
  gone: boolean
  /** Reopened from memory as the panel remounted: gone, it falls back to the list. */
  restored?: true
  cold?: ColdRestoreState
}

// Each bot's open item for the app session, like the panel's settings place: a workspace switch
// unmounts the panel, and coming back reopens it. Explicit null records a session clear so a
// refused localStorage remove cannot resurrect a stale entry on remount.
const openByBot = new Map<string, Open | null>()

export type BotItemWalkOptions = { skipColdRestore?: boolean }

export type BotItemWalkState = {
  uid: string | null
  /** 1-based place and total, or null without a walk. */
  place: { index: number; total: number } | null
  /** A Closed page is being read for a step. */
  pending: boolean
  /** The last step's page read failed. */
  failed: boolean
  coldPhase?: ColdRestorePhase | null
  canStep: (direction: 1 | -1) => boolean
  open: (uid: string, ownerKey?: string) => void
  step: (direction: 1 | -1) => void
  retry: () => void
  markGone: (uid: string) => void
  /** Closes the item; returns what it left, for Back's focus. */
  close: () => { uid: string; walk: BotItemWalk | null } | null
}

export type BotItemWalkController = BotItemWalkState & {
  ownerKey: string | null
  coldPhase: ColdRestorePhase | null
  coldDeferredReason: 'offline' | 'read_failed' | null
  settleColdRestore: (result: BotItemRestoreResult) => void
  retryColdRestore: () => void
  setOwnerKey: (uid: string, ownerKey: string) => void
}

/** What a walk reads of its list: one bot's, or a group's merged. */
export type BotItemWalkList = Pick<
  BotItemsShownList,
  'groups' | 'closedTotal' | 'loadMoreClosed' | 'closedEnded'
> & {
  closedWalk?: GroupClosedPaging['closedWalk']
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

const makeColdOpen = (stored: StoredOpenItem, cold: ColdRestoreState): Open => ({
  uid: stored.uid,
  ...(stored.ownerKey ? { ownerKey: stored.ownerKey } : {}),
  walk: null,
  gone: false,
  restored: true,
  cold
})

export function useBotItemWalk(
  list: BotItemWalkList,
  botKey: string,
  options?: BotItemWalkOptions
): BotItemWalkController {
  const isGroup = isGroupWalkKey(botKey)
  const [initial] = useState(() =>
    hydrateWalkEntry(
      openByBot.has(botKey),
      openByBot.get(botKey),
      botKey,
      isGroup,
      options?.skipColdRestore,
      makeColdOpen
    )
  )
  const [current, setCurrent] = useState<Open | null>(initial.open)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<1 | -1 | null>(null)
  // A page read that lands after Back or another open is dropped.
  const generation = useRef(0)
  // Not kept in `openByBot`: a remounted panel shows the default list again.
  const heldList = useRef<BotItemWalkList | null>(null)
  const liveRef = useRef<Open | null>(initial.open)
  // `undefined` means disk was not read (skipColdRestore), distinct from known-empty `null`.
  const lastPersisted = useRef<StoredOpenItem | null | undefined>(initial.persisted)
  useEffect(() => {
    liveRef.current = current
    if (current !== null || lastPersisted.current !== undefined) {
      openByBot.set(botKey, current)
    }
  }, [botKey, current])

  const commit = useCallback(
    (next: Open | null): void => {
      liveRef.current = next
      openByBot.set(botKey, next)
      setCurrent(next)
    },
    [botKey]
  )

  const settle = useCallback(
    (next: Open | null): void => {
      generation.current++
      if (next === null || next.cold?.phase === 'cold_deferred') {
        heldList.current = null
      }
      setPending(false)
      setFailed(null)
      commit(next)
    },
    [commit]
  )

  const { commitStored, persistOpen, setOwnerKey, settleColdRestore, retryColdRestore } =
    useWalkColdPersistence(botKey, isGroup, liveRef, lastPersisted, commit, settle)

  const open = (uid: string, ownerKey?: string): void => {
    heldList.current = list.held ? list : null
    const walk = botItemWalkOf(list.groups, list.closedTotal, uid)
    const closedWalk =
      walk && walk.total > walk.uids.length ? list.closedWalk?.capture() : undefined
    persistOpen(uid, ownerKey)
    settle({ uid, ...(ownerKey ? { ownerKey } : {}), walk, closedWalk, gone: false })
  }

  const moved = (from: Open, walk: BotItemWalk, to: string): Open => ({
    uid: to,
    closedWalk: from.closedWalk,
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
      persistOpen(first.uid)
      settle(moved(current, current.walk, first.uid))
      return
    }
    // The next member is a Closed item the walk hasn't read: the host's next page has it. The live
    // list isn't consulted, so items closed since opening stay out until Back.
    const walk = current.walk
    const bounds = current.closedWalk
    const from = heldList.current ?? list
    const paging = from.closedWalk
    const loadMore = bounds && paging ? () => paging.load(bounds, walk.uids) : from.loadMoreClosed
    if (!loadMore) {
      // No page left: the count was more than the host holds. Otherwise a refresh is re-reading the
      // list's pages; Retry steps again once it's done.
      if (from.closedEnded) {
        if (liveRef.current?.uid === current.uid) {
          commit({ ...liveRef.current, walk: botItemWalkExtend(walk, [], true) })
        }
      } else {
        setFailed(direction)
      }
      return
    }
    const mine = ++generation.current
    const uid = current.uid
    setPending(true)
    setFailed(null)
    loadMore()
      .then((page) => {
        if (generation.current !== mine) {
          return
        }
        generation.current++
        setPending(false)
        const read = botItemWalkExtend(walk, page.items, !page.more)
        const next = botItemWalkStep(read, uid, direction)
        // Lands on the open item as it is now, not as the step saw it: a deletion while the page read
        // (markGone) either marked it gone, so the move drops it, or closed it, so nothing reopens.
        const latest = liveRef.current
        if (latest?.uid !== uid) {
          return
        }
        if (next?.kind === 'open') {
          persistOpen(next.uid)
          commit(moved(latest, read, next.uid))
        } else {
          commit({ ...latest, walk: read })
        }
      })
      .catch((error: unknown) => {
        console.warn('[bots] items: reading closed items for the next item failed', error)
        if (generation.current === mine) {
          setPending(false)
          setFailed(direction)
        }
      })
  }

  const coldPhase = current?.cold?.phase ?? null
  const shown = coldPhase === 'cold_deferred' ? null : current
  const index = shown?.walk ? botItemWalkIndex(shown.walk, shown.uid) : null
  return {
    uid: shown?.uid ?? null,
    ownerKey: current?.ownerKey ?? null,
    place: shown?.walk && index !== null ? { index: index + 1, total: shown.walk.total } : null,
    pending,
    failed: failed !== null,
    coldPhase,
    coldDeferredReason: coldPhase === 'cold_deferred' ? (current?.cold?.reason ?? null) : null,
    canStep: (direction) =>
      !pending && shown?.walk != null && botItemWalkStep(shown.walk, shown.uid, direction) !== null,
    open,
    step,
    retry: () => {
      if (failed !== null) {
        step(failed)
      }
    },
    markGone: (uid) => {
      const prev = liveRef.current
      if (prev?.uid !== uid || prev.cold?.phase === 'cold_deferred') {
        return
      }
      if (prev.restored) {
        const expected = storedOpenOf(prev, isGroup)
        if (expected && writeStoredOpenItem(botKey, null, expected)) {
          lastPersisted.current = null
        }
        commit(null)
      } else if (!prev.gone) {
        commit({ ...prev, gone: true })
      }
    },
    close: () => {
      const prev = liveRef.current
      const left =
        prev && prev.cold?.phase !== 'cold_deferred' ? { uid: prev.uid, walk: prev.walk } : null
      heldList.current = null
      commitStored(null)
      settle(null)
      return left
    },
    settleColdRestore,
    retryColdRestore,
    setOwnerKey
  }
}
