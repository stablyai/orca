import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { SectionList, SectionListData } from 'react-native'

type WithId = { row: { worktreeId: string; isActive?: boolean } }

type ScrollToIndexFailure = {
  averageItemLength: number
  highestMeasuredFrameIndex: number
  index: number
}

// Caps consecutive attempts that measure no new rows; a long list needs many attempts to reach its end.
const MAX_STALLED_SCROLL_RETRIES = 6

// Scroll only when the active workspace changes; revealing the same workspace after search/unfold must not yank the list. Retry unmeasured variable-height rows.
export function useActiveWorktreeScroll<T extends WithId, S>(
  sections: readonly (SectionListData<T, S> & { data: readonly T[] })[],
  collapsedGroups?: ReadonlySet<string>,
  enabled = true
): {
  sectionListRef: React.RefObject<SectionList<T, S> | null>
  onScrollToIndexFailed: (info: ScrollToIndexFailure) => void
  cancelScrollRetry: () => void
} {
  const sectionListRef = useRef<SectionList<T, S>>(null)
  const lastScrolledActiveIdRef = useRef<string | null>(null)
  // The last workspace highlighted, scrolled to or not: a hidden row coming back is no change.
  const seenActiveIdRef = useRef<string | null>(null)
  const collapsedGroupsRef = useRef(collapsedGroups)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const enabledRef = useRef(enabled)
  const retryProgressRef = useRef({ stalledRetries: 0, highestMeasuredFrameIndex: 0 })

  const cancelScrollRetry = useCallback(() => {
    lastScrolledActiveIdRef.current = null
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    enabledRef.current = enabled
    if (!enabled && retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
      // Resume an unfinished retry once the list becomes visible again.
      if (seenActiveIdRef.current === lastScrolledActiveIdRef.current) {
        seenActiveIdRef.current = null
      }
    }
  }, [enabled])

  useEffect(() => cancelScrollRetry, [cancelScrollRetry])

  const activeWorktreeId = useMemo(() => {
    for (const section of sections) {
      const match = section.data.find((item) => item.row.isActive)
      if (match) {
        return match.row.worktreeId
      }
    }
    return null
  }, [sections])

  // Use the current active id to reject deferred retries after selection changes.
  const activeWorktreeIdRef = useRef<string | null>(activeWorktreeId)
  activeWorktreeIdRef.current = activeWorktreeId

  const scrollToWorktree = useCallback(
    (worktreeId: string): void => {
      for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
        const rowIndex = sections[sectionIndex].data.findIndex(
          (item) => item.row.worktreeId === worktreeId
        )
        if (rowIndex !== -1) {
          // React Native reports an unmeasured row before scrollToLocation returns, so record the retry target first.
          lastScrolledActiveIdRef.current = worktreeId
          sectionListRef.current?.scrollToLocation({
            sectionIndex,
            // Item 0 is the section header.
            itemIndex: rowIndex + 1,
            viewPosition: 0.5,
            animated: true
          })
          return
        }
      }
    },
    [sections]
  )

  // Update with the list's own commit: a retry firing before a passive effect could use an old index past the end, which throws.
  const scrollToWorktreeRef = useRef(scrollToWorktree)
  useLayoutEffect(() => {
    scrollToWorktreeRef.current = scrollToWorktree
  }, [scrollToWorktree])

  useEffect(() => {
    const folded = collapsedGroupsRef.current !== collapsedGroups
    collapsedGroupsRef.current = collapsedGroups
    if (!enabled || !activeWorktreeId || activeWorktreeId === seenActiveIdRef.current) {
      return
    }
    seenActiveIdRef.current = activeWorktreeId
    if (!folded) {
      retryProgressRef.current = { stalledRetries: 0, highestMeasuredFrameIndex: 0 }
      scrollToWorktree(activeWorktreeId)
    }
  }, [collapsedGroups, activeWorktreeId, scrollToWorktree, enabled])

  const onScrollToIndexFailed = useCallback((info: ScrollToIndexFailure) => {
    const target = lastScrolledActiveIdRef.current
    if (!target || !enabledRef.current) {
      return
    }
    const progress = retryProgressRef.current
    if (info.highestMeasuredFrameIndex > progress.highestMeasuredFrameIndex) {
      progress.highestMeasuredFrameIndex = info.highestMeasuredFrameIndex
      progress.stalledRetries = 0
    }
    if (progress.stalledRetries >= MAX_STALLED_SCROLL_RETRIES) {
      return
    }
    progress.stalledRetries += 1
    // An unmeasured row is outside the render window, so move the window there before retrying.
    if (info.averageItemLength > 0) {
      sectionListRef.current
        ?.getScrollResponder()
        ?.scrollTo({ y: info.averageItemLength * info.index, animated: false })
    }
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
    }
    // Wait for layout even when nothing is measured yet, so the retry cap is not spent in one tick.
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null
      if (enabledRef.current && activeWorktreeIdRef.current === target) {
        scrollToWorktreeRef.current(target)
      }
    }, 120)
  }, [])

  return { sectionListRef, onScrollToIndexFailed, cancelScrollRetry }
}
