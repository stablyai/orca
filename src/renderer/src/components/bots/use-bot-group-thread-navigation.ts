import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import {
  findBotGroupThreadAncestorIds,
  type BotGroupThreadRoot
} from '../../../../shared/bots/bot-group'
import type { BotGroupNewReplyNotice } from './BotGroupNewReplyPill'
import {
  collectBotReplies,
  collectMessagePlacements,
  findThreadNodeElement,
  offViewportDirection,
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
  scrollRef
}: {
  roomId: string
  forest: readonly BotGroupThreadRoot[]
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const [navState, setNavState] = useState<ScopedNavState>(() => emptyNavState(roomId))
  const seenRef = useRef<{
    roomId: string
    keys: Set<string>
    placements: Map<string, MessagePlacement>
  } | null>(null)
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
        seenRef.current = {
          roomId,
          keys: new Set(entries.map((entry) => entry.key)),
          placements
        }
      }
      return
    }
    const seen = seenRef.current.keys
    const prevPlacements = seenRef.current.placements
    const arrived = entries.filter((entry) => !seen.has(entry.key))
    for (const entry of arrived) {
      seen.add(entry.key)
    }
    const reparented: {
      nodeId: string
      rootId: string
      topicPreview: string
      authorName: string
    }[] = []
    for (const [messageId, next] of placements) {
      const previous = prevPlacements.get(messageId)
      if (
        previous &&
        next.parentId !== null &&
        (previous.rootId !== next.rootId || previous.parentId !== next.parentId)
      ) {
        reparented.push({
          nodeId: messageId,
          rootId: next.rootId,
          topicPreview: next.topicPreview,
          authorName: next.authorName
        })
      }
    }
    seenRef.current.placements = placements

    const moved = reparented.at(-1)
    if (moved) {
      const direction = offViewportDirection(scrollRef.current, moved.nodeId, moved.rootId, {
        collapsedIds: collapsedIdsRef.current,
        ancestorIds: findBotGroupThreadAncestorIds(forest, moved.nodeId)
      })
      if (direction) {
        setNavState((prev) => {
          const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
          return {
            ...base,
            newReplyNotice: {
              kind: 'grouped',
              nodeId: moved.nodeId,
              direction,
              authorName: moved.authorName,
              topicPreview: moved.topicPreview,
              count: 1
            }
          }
        })
        return
      }
    }

    const latest = arrived.at(-1)
    if (!latest) {
      return
    }
    const direction = offViewportDirection(scrollRef.current, latest.nodeId, latest.rootId, {
      collapsedIds: collapsedIdsRef.current,
      ancestorIds: findBotGroupThreadAncestorIds(forest, latest.nodeId)
    })
    if (!direction) {
      return
    }
    setNavState((prev) => {
      const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
      return {
        ...base,
        newReplyNotice: {
          kind: 'reply',
          nodeId: latest.nodeId,
          direction,
          authorName: latest.authorName,
          avatar: latest.avatar,
          topicPreview: latest.topicPreview,
          count:
            (base.newReplyNotice?.kind === 'reply' ? base.newReplyNotice.count : 0) + arrived.length
        }
      }
    })
  }, [forest, roomId, scrollRef])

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

  const jumpToNode = useCallback(
    (nodeId: string) => {
      const scrollToken = ++scrollTokenRef.current
      const ancestors = findBotGroupThreadAncestorIds(forest, nodeId)
      setNavState((prev) => {
        const base = prev.roomId === roomId ? prev : emptyNavState(roomId)
        const nextCollapsed = new Set(base.collapsedIds)
        for (const id of ancestors) {
          nextCollapsed.delete(id)
        }
        nextCollapsed.delete(nodeId)
        return {
          ...base,
          collapsedIds: nextCollapsed,
          newReplyNotice: null
        }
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
          if (scrollToken !== scrollTokenRef.current) {
            return
          }
          flashHighlight(nodeId)
        })
      }
      requestAnimationFrame(() => runScroll(2))
    },
    [flashHighlight, forest, roomId, scrollRef]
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
