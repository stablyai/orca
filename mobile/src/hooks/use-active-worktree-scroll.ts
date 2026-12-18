import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { SectionList, SectionListData } from 'react-native'

type WithId = { row: { worktreeId: string; isActive?: boolean } }

// Scroll only when the active workspace changes; revealing the same workspace after search/unfold must not yank the list. Retry unmeasured variable-height rows.
export function useActiveWorktreeScroll<T extends WithId, S>(
  sections: readonly (SectionListData<T, S> & { data: readonly T[] })[],
  collapsedGroups?: ReadonlySet<string>,
  enabled = true
): {
  sectionListRef: React.RefObject<SectionList<T, S> | null>
  onScrollToIndexFailed: (info: { averageItemLength: number }) => void
} {
  const sectionListRef = useRef<SectionList<T, S>>(null)
  const lastScrolledActiveIdRef = useRef<string | null>(null)
  // The last workspace highlighted, scrolled to or not: a hidden row coming back is no change.
  const seenActiveIdRef = useRef<string | null>(null)
  const collapsedGroupsRef = useRef(collapsedGroups)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const enabledRef = useRef(enabled)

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

  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
    },
    []
  )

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
    (worktreeId: string): boolean => {
      for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
        const itemIndex = sections[sectionIndex].data.findIndex(
          (item) => item.row.worktreeId === worktreeId
        )
        if (itemIndex !== -1) {
          sectionListRef.current?.scrollToLocation({
            sectionIndex,
            itemIndex,
            viewPosition: 0.5,
            animated: true
          })
          return true
        }
      }
      return false
    },
    [sections]
  )

  useEffect(() => {
    const folded = collapsedGroupsRef.current !== collapsedGroups
    collapsedGroupsRef.current = collapsedGroups
    if (!enabled || !activeWorktreeId || activeWorktreeId === seenActiveIdRef.current) {
      return
    }
    seenActiveIdRef.current = activeWorktreeId
    if (!folded && scrollToWorktree(activeWorktreeId)) {
      lastScrolledActiveIdRef.current = activeWorktreeId
    }
  }, [collapsedGroups, activeWorktreeId, scrollToWorktree, enabled])

  const onScrollToIndexFailed = useCallback(
    (info: { averageItemLength: number }) => {
      const target = lastScrolledActiveIdRef.current
      if (!target || !enabledRef.current) {
        return
      }
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current)
      }
      retryTimerRef.current = setTimeout(
        () => {
          retryTimerRef.current = null
          if (enabledRef.current && activeWorktreeIdRef.current === target) {
            scrollToWorktree(target)
          }
        },
        info.averageItemLength > 0 ? 120 : 0
      )
    },
    [scrollToWorktree]
  )

  return { sectionListRef, onScrollToIndexFailed }
}
