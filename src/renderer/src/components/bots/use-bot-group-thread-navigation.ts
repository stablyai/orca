import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import {
  findBotGroupThreadAncestorPath,
  type BotGroupThreadRoot
} from '../../../../shared/bots/bot-group'
import type { BotGroupNewReplyNotice } from './BotGroupNewReplyPill'
import {
  collectBotReplies,
  collectMessagePlacements,
  filterOffViewportEntries,
  findReparentedMessages,
  findThreadNodeElement,
  scrollIntoViewAsync,
  type MessagePlacement
} from './bot-group-thread-viewport'

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set()

type ScopedNavState = {
  roomId: string
  collapsedIds: ReadonlySet<string>
  highlightedNodeId: string | null
  newReplyNotice: BotGroupNewReplyNotice | null
}

function emptyNavState(roomId: string): ScopedNavState {
  return {
    roomId,
    collapsedIds: EMPTY_COLLAPSED,
    highlightedNodeId: null,
    newReplyNotice: null
  }
}

/**
 * Manages collapsible branch state, Plan A off-viewport async reply detection, and
 * smooth auto-expand + scroll-completion highlight navigation for a Bot Group thread tree.
 */
export function useBotGroupThreadNavigation({
  roomId,
  forest,
  scrollRef,
  historyReplyKeys
}: {
  roomId: string
  forest: readonly BotGroupThreadRoot[]
  scrollRef: RefObject<HTMLDivElement | null>
  historyReplyKeys?: ReadonlySet<string>
}) {
  const [navState, setNavState] = useState<ScopedNavState>(() => emptyNavState(roomId))
  const seenRef = useRef<{
    roomId: string
    keys: Set<string>
    placements: Map<string, MessagePlacement>
  } | null>(null)
  const pendingJumpRef = useRef<{ roomId: string; nodeId: string; scrollToken: number } | null>(
    null
  )
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollTokenRef = useRef(0)

  const current = navState.roomId === roomId ? navState : emptyNavState(roomId)
  const collapsedIdsRef = useRef<ReadonlySet<string>>(current.collapsedIds)

  useLayoutEffect(() => {
    collapsedIdsRef.current = current.collapsedIds
  }, [current.collapsedIds])

  useEffect(
    () => () => {
      scrollTokenRef.current += 1
      pendingJumpRef.current = null
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current)
      }
    },
    []
  )

  useEffect(() => {
    const entries = collectBotReplies(forest)
    const placements = collectMessagePlacements(forest)
    if (seenRef.current === null || seenRef.current.roomId !== roomId) {
      if (forest.length > 0) {
        const keys = new Set(entries.map((entry) => entry.key))
        if (historyReplyKeys) {
          for (const key of historyReplyKeys) {
            keys.add(key)
          }
        }
        seenRef.current = { roomId, keys, placements }
      }
      return
    }
    const seen = seenRef.current.keys
    if (historyReplyKeys) {
      for (const key of historyReplyKeys) {
        seen.add(key)
      }
    }
    const prevPlacements = seenRef.current.placements
    const arrived = entries.filter((entry) => !seen.has(entry.key))
    for (const entry of arrived) {
      seen.add(entry.key)
    }
    const reparented = findReparentedMessages(prevPlacements, placements)
    seenRef.current.placements = placements

    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    const moved = filterOffViewportEntries(
      reparented,
      scroller,
      forest,
      collapsedIdsRef.current
    ).at(-1)
    const offViewportArrivals = moved
      ? []
      : filterOffViewportEntries(arrived, scroller, forest, collapsedIdsRef.current)
    const latest = offViewportArrivals.at(-1)
    if (!moved && !latest) {
      return
    }
    let cancelled = false
    const arrivalCount = offViewportArrivals.length
    queueMicrotask(() => {
      if (cancelled) {
        return
      }
      setNavState((prev) => {
        const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
        if (moved) {
          return {
            ...base,
            newReplyNotice: {
              kind: 'grouped',
              nodeId: moved.entry.nodeId,
              direction: moved.direction,
              authorName: moved.entry.authorName,
              topicPreview: moved.entry.topicPreview,
              count: 1
            }
          }
        }
        if (!latest) {
          return prev
        }
        return {
          ...base,
          newReplyNotice: {
            kind: 'reply',
            nodeId: latest.entry.nodeId,
            direction: latest.direction,
            authorName: latest.entry.authorName,
            avatar: latest.entry.avatar,
            topicPreview: latest.entry.topicPreview,
            count:
              (base.newReplyNotice?.kind === 'reply' ? base.newReplyNotice.count : 0) + arrivalCount
          }
        }
      })
    })
    return () => {
      cancelled = true
    }
  }, [forest, historyReplyKeys, roomId, scrollRef])

  const toggleCollapse = useCallback(
    (branchId: string) => {
      setNavState((prev) => {
        const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
        const next = new Set(base.collapsedIds)
        if (next.has(branchId)) {
          next.delete(branchId)
        } else {
          next.add(branchId)
        }
        return { ...base, collapsedIds: next }
      })
    },
    [roomId]
  )

  const expandBranch = useCallback(
    (branchId: string) => {
      setNavState((prev) => {
        const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
        if (!base.collapsedIds.has(branchId)) {
          return prev
        }
        const next = new Set(base.collapsedIds)
        next.delete(branchId)
        return { ...base, collapsedIds: next }
      })
    },
    [roomId]
  )

  const flashHighlight = useCallback(
    (nodeId: string) => {
      setNavState((prev) => {
        const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
        return { ...base, highlightedNodeId: nodeId }
      })
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current)
      }
      highlightTimerRef.current = setTimeout(() => {
        setNavState((prev) =>
          prev.roomId === roomId && prev.highlightedNodeId === nodeId
            ? { ...prev, highlightedNodeId: null }
            : prev
        )
      }, 2400)
    },
    [roomId]
  )

  const executeJump = useCallback(
    (nodeId: string, ancestors: readonly string[], scrollToken: number) => {
      setNavState((prev) => {
        const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
        const nextCollapsed = new Set(base.collapsedIds)
        for (const id of ancestors) {
          nextCollapsed.delete(id)
        }
        nextCollapsed.delete(nodeId)
        return { ...base, collapsedIds: nextCollapsed, newReplyNotice: null }
      })
      const runScroll = (retriesLeft: number): void => {
        if (scrollToken !== scrollTokenRef.current) {
          return
        }
        const scroller = scrollRef.current
        const target = scroller ? findThreadNodeElement(scroller, nodeId) : null
        if (!scroller || !target) {
          flashHighlight(nodeId)
          return
        }
        if (retriesLeft > 0 && target.closest('[hidden], [data-thread-until-found="hidden"]')) {
          requestAnimationFrame(() => runScroll(retriesLeft - 1))
          return
        }
        void scrollIntoViewAsync(
          target,
          { behavior: motionSafeScrollBehavior(), block: 'center' },
          scroller
        ).then(() => {
          if (scrollToken === scrollTokenRef.current) {
            flashHighlight(nodeId)
          }
        })
      }
      requestAnimationFrame(() => runScroll(2))
    },
    [flashHighlight, roomId, scrollRef]
  )

  useEffect(() => {
    const pending = pendingJumpRef.current
    if (!pending) {
      return
    }
    if (pending.roomId !== roomId) {
      pendingJumpRef.current = null
      return
    }
    const ancestors = findBotGroupThreadAncestorPath(forest, pending.nodeId)
    if (ancestors === null) {
      return
    }
    pendingJumpRef.current = null
    executeJump(pending.nodeId, ancestors, pending.scrollToken)
  }, [executeJump, forest, roomId])

  const jumpToNode = useCallback(
    (nodeId: string) => {
      const scrollToken = ++scrollTokenRef.current
      const ancestors = findBotGroupThreadAncestorPath(forest, nodeId)
      if (ancestors === null) {
        pendingJumpRef.current = { roomId, nodeId, scrollToken }
        return
      }
      pendingJumpRef.current = null
      executeJump(nodeId, ancestors, scrollToken)
    },
    [executeJump, forest, roomId]
  )

  const viewNewReply = useCallback(() => {
    if (current.newReplyNotice) {
      jumpToNode(current.newReplyNotice.nodeId)
    }
  }, [current.newReplyNotice, jumpToNode])

  const dismissNewReply = useCallback(() => {
    setNavState((prev) => {
      const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
      return base.newReplyNotice ? { ...base, newReplyNotice: null } : prev
    })
  }, [roomId])

  return {
    collapsedIds: current.collapsedIds,
    highlightedNodeId: current.highlightedNodeId,
    newReplyNotice: current.newReplyNotice,
    toggleCollapse,
    expandBranch,
    highlightNode: flashHighlight,
    jumpToNode,
    viewNewReply,
    dismissNewReply
  }
}
