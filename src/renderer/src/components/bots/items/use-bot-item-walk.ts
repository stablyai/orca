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
} from '../../../../../shared/bots/items/bot-item-walk'
import type { GroupClosedPaging, GroupClosedWalk } from '../groups/bot-group-closed-page-load'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { BotItemRestoreResult } from './bot-item-cold-restore'
import {
  readStoredOpenItem,
  isGroupWalkKey,
  OPEN_BOT_ITEM_STORAGE_KEY,
  writeStoredOpenItem,
  type StoredOpenItem
} from './opening/bot-item-open-storage'
import { botItemCursorPlace, botItemReaches } from '#shared/bots/items/bot-item-merge'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import type { BotItemsClosedPage, BotItemsShownList } from './list/use-bot-items-shown-list'

export { OPEN_BOT_ITEM_STORAGE_KEY, type BotItemRestoreResult }
export type ColdRestorePhase = 'cold_pending' | 'cold_deferred' | 'settled'

type Open = {
  uid: string
  ownerKey?: string
  /** Null when no section of the list it opened over holds it (a chat chip's item not loaded or filtered out). */
  walk: BotItemWalk | null
  closedWalk?: GroupClosedWalk
  singleClosed?: ReturnType<typeof captureSingleClosed>
  /** Deleted while open: it leaves the walk once stepped away from. */
  gone: boolean
  /** Reopened from memory as the panel remounted: gone, it falls back to the list. */
  restored?: true
  // The visible owner may change even when another window wins the storage comparison.
  expected: StoredOpenItem | null
  phase?: ColdRestorePhase
  deferred?: 'offline' | 'read_failed'
}

// Each bot's open item for the app session, like the panel's settings place: a workspace switch
// unmounts the panel, and coming back reopens it. Explicit null records a session clear so a
// refused localStorage remove cannot resurrect a stale entry on remount.
const openByBot = new Map<string, Open | null>()

export type BotItemWalkOptions = Pick<BotItemsListRead['counts'], 'done' | 'canceled'> & {
  skipColdRestore?: boolean
}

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
  close: (options?: { automatic: boolean }) => { uid: string; walk: BotItemWalk | null } | null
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

function restore(botKey: string, skip?: boolean): Open | null {
  const kept = openByBot.get(botKey)
  if (kept !== undefined) {
    const pending = kept?.phase && kept.phase !== 'settled'
    return !kept || (pending && skip)
      ? null
      : { ...kept, restored: true, phase: pending ? 'cold_pending' : undefined }
  }
  const saved = skip ? null : readStoredOpenItem(botKey)
  return (
    saved && {
      ...saved,
      expected: saved,
      walk: null,
      gone: false,
      restored: true,
      phase: 'cold_pending'
    }
  )
}

function select(botKey: string, uid: string, ownerKey?: string): StoredOpenItem | null {
  const next = isGroupWalkKey(botKey) && !ownerKey ? null : { uid, ownerKey }
  if (writeStoredOpenItem(botKey, next)) {
    return next
  }
  writeStoredOpenItem(botKey, null)
  return null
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
  options?: BotItemWalkOptions
): BotItemWalkController {
  const isGroup = isGroupWalkKey(botKey)
  const [current, setCurrent] = useState(() => restore(botKey, options?.skipColdRestore))
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<1 | -1 | null>(null)
  // A page read that lands after Back or another open is dropped.
  const generation = useRef(0)
  // Not kept in `openByBot`: a remounted panel reads its list again.
  const heldList = useRef<BotItemWalkList | null>(null)
  const liveRef = useRef(current)
  const skippedRestore = useRef(options?.skipColdRestore)
  const cancelStep = useCallback(() => {
    generation.current++
  }, [])
  useEffect(() => {
    if (liveRef.current || !skippedRestore.current) {
      openByBot.set(botKey, liveRef.current)
    }
  }, [botKey])
  useEffect(() => cancelStep, [cancelStep])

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
      cancelStep()
      if (next === null || next.phase === 'cold_deferred') {
        heldList.current = null
      }
      setPending(false)
      setFailed(null)
      commit(next)
    },
    [commit, cancelStep]
  )

  const setOwnerKey = useCallback(
    (uid: string, ownerKey: string) => {
      const prev = liveRef.current
      if (
        isGroup &&
        prev?.uid === uid &&
        prev.ownerKey !== ownerKey &&
        prev.phase !== 'cold_deferred'
      ) {
        const next = { uid, ownerKey }
        const expected = writeStoredOpenItem(botKey, next, prev.expected) ? next : prev.expected
        commit({ ...prev, ownerKey, expected })
      }
    },
    [botKey, isGroup, commit]
  )
  const settleColdRestore = useCallback(
    (result: BotItemRestoreResult) => {
      const prev = liveRef.current
      if (prev?.phase !== 'cold_pending') {
        return
      }
      if (!prev.deferred) {
        track('bot_item_restore_outcome', { panel: isGroup ? 'group' : 'bot', result })
      }
      if (result === 'shown') {
        commit({ ...prev, phase: 'settled' })
      } else if (result === 'offline' || result === 'read_failed') {
        settle({ ...prev, phase: 'cold_deferred', deferred: result })
      } else {
        writeStoredOpenItem(botKey, null, prev.expected)
        settle(null)
      }
    },
    [botKey, isGroup, commit, settle]
  )
  const retryColdRestore = useCallback(() => {
    const prev = liveRef.current
    if (prev?.phase === 'cold_deferred') {
      commit({ ...prev, phase: 'cold_pending' })
    }
  }, [commit])

  const open = (uid: string, ownerKey?: string): void => {
    heldList.current = list.held ? list : null
    const boardCounts =
      options && ('done' in options || 'canceled' in options) ? options : undefined
    // A held scope with a closed reader can only walk its loaded cards.
    const counts = boardCounts && list.closedEnded ? {} : boardCounts
    const walk = botItemWalkOf(list.groups, list.closedTotal, uid, counts)
    const paged = walk && walk.total > walk.uids.length
    const closedWalk = paged ? list.closedWalk?.capture(walk.closedStatus) : undefined
    const singleClosed =
      paged && walk.closedStatus && !closedWalk && !list.closedEnded
        ? captureSingleClosed(list)
        : undefined
    const expected = select(botKey, uid, ownerKey)
    settle({ uid, ownerKey, expected, walk, closedWalk, singleClosed, gone: false })
  }

  const moved = (from: Open, walk: BotItemWalk, to: string): Open => ({
    uid: to,
    expected: select(botKey, to),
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
        const latest = liveRef.current
        if (latest?.uid !== uid) {
          return
        }
        commit(next?.kind === 'open' ? moved(latest, read, next.uid) : { ...latest, walk: read })
      })
      .catch((error: unknown) => {
        console.warn('[bots] items: reading closed items for the next item failed', error)
        if (generation.current === mine) {
          setPending(false)
          setFailed(direction)
        }
      })
  }

  const coldPhase = current?.phase ?? null
  const shown = coldPhase === 'cold_deferred' ? null : current
  const index = shown?.walk ? botItemWalkIndex(shown.walk, shown.uid) : null
  return {
    uid: shown?.uid ?? null,
    ownerKey: current?.ownerKey ?? null,
    place: shown?.walk && index !== null ? { index: index + 1, total: shown.walk.total } : null,
    pending,
    failed: failed !== null,
    coldPhase,
    coldDeferredReason: coldPhase === 'cold_deferred' ? (current?.deferred ?? null) : null,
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
      if (prev?.uid !== uid || prev.phase === 'cold_deferred') {
        return
      }
      if (prev.restored) {
        writeStoredOpenItem(botKey, null, prev.expected)
        settle(null)
      } else if (!prev.gone) {
        commit({ ...prev, gone: true })
      }
    },
    close: (options) => {
      const prev = liveRef.current
      writeStoredOpenItem(botKey, null, options?.automatic ? (prev?.expected ?? null) : undefined)
      settle(null)
      return prev && prev.phase !== 'cold_deferred' ? { uid: prev.uid, walk: prev.walk } : null
    },
    settleColdRestore,
    retryColdRestore,
    setOwnerKey
  }
}
