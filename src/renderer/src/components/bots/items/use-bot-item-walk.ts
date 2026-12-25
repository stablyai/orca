// The open item and the walk it steps through: the section it opened from. Stepping onto a Closed item not
// paged in yet reads the next page first; the current item stays up meanwhile, and a failed read keeps the
// place for Retry.
import { useCallback, useEffect, useRef, useState } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import {
  botItemWalkDrop,
  botItemWalkExtend,
  botItemWalkIndex,
  botItemWalkOf,
  botItemWalkStep,
  type BotItemWalk
} from '../../../../../shared/bots/bot-item-walk'
import type { GroupClosedPaging, GroupClosedWalk } from '../bot-group-closed-page-load'
import {
  isGroupWalkKey,
  OPEN_BOT_ITEM_STORAGE_KEY,
  readStoredOpenItem,
  writeStoredOpenItem,
  type BotItemRestoreResult,
  type StoredOpenItem
} from './bot-item-cold-restore'
import type { BotItemsShownList } from './use-bot-items-shown-list'

export { OPEN_BOT_ITEM_STORAGE_KEY, type BotItemRestoreResult }

type Open = {
  uid: string
  /** Null when no section of the list it opened over holds it (a chat chip's item not loaded or filtered out). */
  walk: BotItemWalk | null
  closedWalk?: GroupClosedWalk
  /** Deleted while open: it leaves the walk once stepped away from. */
  gone: boolean
  /** Reopened from memory as the panel remounted: gone, it falls back to the list. */
  restored?: true
  /** Reopened from localStorage on a cold miss; cleared once the first authoritative load settles. */
  coldRestored?: true
  /** Saved owning member key (`botRefKey`) for a cold-restored group item. */
  restoredOwnerKey?: string
  /** Last owner key committed to storage for a group item, avoiding redundant writes on warm remount. */
  persistedOwnerKey?: string
}

// Each bot's open item for the app session, like the panel's settings place: a workspace switch
// unmounts the panel, and coming back reopens it. Explicit null records a session clear so a
// refused localStorage remove cannot resurrect a stale entry on remount.
const openByBot = new Map<string, Open | null>()

export function resetBotItemWalkMemoryForTests(): void {
  openByBot.clear()
}

export type BotItemWalkOptions = {
  /** Skip reading persisted storage on a cold miss (e.g. an explicit open request is pending). */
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
  /** True while an item reopened from disk after a restart has not settled yet. */
  coldRestored?: boolean
  canStep: (direction: 1 | -1) => boolean
  open: (uid: string) => void
  step: (direction: 1 | -1) => void
  retry: () => void
  markGone: (uid: string) => void
  /** Closes the item; returns what it left, for Back's focus. */
  close: () => { uid: string; walk: BotItemWalk | null } | null
}

export type BotItemWalkController = BotItemWalkState & {
  coldRestored: boolean
  restoredOwnerKey: string | null
  settleColdRestore: (result: BotItemRestoreResult) => void
  syncOwnerKey: (uid: string | null, ownerKey: string | null) => void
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

function initialOpenItem(botKey: string, skipColdRestore?: boolean): Open | null {
  if (openByBot.has(botKey)) {
    const kept = openByBot.get(botKey)
    return kept ? { ...kept, restored: true, coldRestored: undefined } : null
  }
  const stored = skipColdRestore ? null : readStoredOpenItem(botKey)
  if (!stored) {
    return null
  }
  return {
    uid: stored.uid,
    walk: null,
    gone: false,
    restored: true,
    coldRestored: true,
    ...(stored.ownerKey
      ? { restoredOwnerKey: stored.ownerKey, persistedOwnerKey: stored.ownerKey }
      : {})
  }
}

function useWalkPersistence(botKey: string, isGroup: boolean, initial: Open | null) {
  const deferredColdRef = useRef(false)
  const lastPersisted = useRef<StoredOpenItem | null>(
    initial && (!isGroup || initial.persistedOwnerKey)
      ? { uid: initial.uid, ...(isGroup ? { ownerKey: initial.persistedOwnerKey } : {}) }
      : null
  )
  const commitStored = useCallback(
    (next: StoredOpenItem | null): void => {
      const prev = lastPersisted.current
      if (prev?.uid === next?.uid && prev?.ownerKey === next?.ownerKey) {
        return
      }
      lastPersisted.current = next
      writeStoredOpenItem(botKey, next)
    },
    [botKey]
  )
  const syncOwnerKey = useCallback(
    (uid: string | null, ownerKey: string | null): void => {
      if (!isGroup || deferredColdRef.current) {
        return
      }
      if (uid === null) {
        commitStored(null)
      } else if (ownerKey !== null) {
        commitStored({ uid, ownerKey })
        const live = openByBot.get(botKey)
        if (live && live.uid === uid && live.persistedOwnerKey !== ownerKey) {
          openByBot.set(botKey, { ...live, persistedOwnerKey: ownerKey })
        }
      } else if (lastPersisted.current && lastPersisted.current.uid !== uid) {
        // Group switched to a new UID before its owner resolved: drop any stale pair on disk.
        commitStored(null)
      }
    },
    [botKey, isGroup, commitStored]
  )
  return { deferredColdRef, commitStored, syncOwnerKey }
}

export function useBotItemWalk(
  list: BotItemWalkList,
  botKey: string,
  options?: BotItemWalkOptions
): BotItemWalkController {
  const isGroup = isGroupWalkKey(botKey)
  const [current, setCurrent] = useState<Open | null>(() =>
    initialOpenItem(botKey, options?.skipColdRestore)
  )
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<1 | -1 | null>(null)
  // A page read that lands after Back or another open is dropped.
  const generation = useRef(0)
  // Not kept in `openByBot`: a remounted panel shows the default list again.
  const heldList = useRef<BotItemWalkList | null>(null)
  const coldSettledRef = useRef(!current?.coldRestored)
  const { deferredColdRef, commitStored, syncOwnerKey } = useWalkPersistence(
    botKey,
    isGroup,
    current
  )

  useEffect(() => {
    if (current) {
      openByBot.set(botKey, current)
      if (!current.coldRestored) {
        coldSettledRef.current = true
      }
      if (!isGroup) {
        commitStored({ uid: current.uid })
      }
    } else if (deferredColdRef.current) {
      // Offline / read_failed cold fallback: keep disk hint for a later mount without holding memory.
      openByBot.delete(botKey)
    } else {
      coldSettledRef.current = true
      openByBot.set(botKey, null)
      commitStored(null)
    }
  }, [botKey, current, isGroup, commitStored, deferredColdRef])

  const settle = useCallback((next: Open | null): void => {
    generation.current++
    setCurrent(next)
    setPending(false)
    setFailed(null)
  }, [])

  const open = (uid: string): void => {
    coldSettledRef.current = true
    deferredColdRef.current = false
    heldList.current = list.held ? list : null
    const walk = botItemWalkOf(list.groups, list.closedTotal, uid)
    const closedWalk =
      walk && walk.total > walk.uids.length ? list.closedWalk?.capture() : undefined
    settle({ uid, walk, closedWalk, gone: false })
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
      coldSettledRef.current = true
      deferredColdRef.current = false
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

  const settleColdRestore = useCallback(
    (result: BotItemRestoreResult): void => {
      if (coldSettledRef.current) {
        return
      }
      coldSettledRef.current = true
      track('bot_item_restore_outcome', { panel: isGroup ? 'group' : 'bot', result })
      if (result === 'shown') {
        setCurrent((prev) => (prev?.coldRestored ? { ...prev, coldRestored: undefined } : prev))
        return
      }
      deferredColdRef.current = result === 'offline' || result === 'read_failed'
      heldList.current = null
      settle(null)
    },
    [isGroup, settle, deferredColdRef]
  )

  const index = current?.walk ? botItemWalkIndex(current.walk, current.uid) : null
  return {
    uid: current?.uid ?? null,
    place: current?.walk && index !== null ? { index: index + 1, total: current.walk.total } : null,
    pending,
    failed: failed !== null,
    coldRestored: Boolean(current?.coldRestored),
    restoredOwnerKey: current?.restoredOwnerKey ?? null,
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
    markGone: (uid) =>
      setCurrent((prev) =>
        prev?.uid !== uid ? prev : prev.restored ? null : prev.gone ? prev : { ...prev, gone: true }
      ),
    close: () => {
      const left = current ? { uid: current.uid, walk: current.walk } : null
      coldSettledRef.current = true
      deferredColdRef.current = false
      heldList.current = null
      settle(null)
      return left
    },
    settleColdRestore,
    syncOwnerKey
  }
}
