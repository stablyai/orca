import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useWindowDimensions, type SectionList, type SectionListData } from 'react-native'

type WithId = { row: { worktreeId: string; isActive?: boolean } }

type ScrollToIndexFailure = { averageItemLength: number; index: number }

const ROW_HEIGHT = 63
// The bars above and below the rows.
const CHROME_HEIGHT = 200
// The list shows wherever it is by then: unmeasured rows never hold it back longer.
const PLACE_WITHIN_MS = 300

/** Where the active row sits, or null when the list's first screen already shows it. */
function activeRowBelow(
  sections: readonly { data: readonly WithId[] }[],
  firstScreen: number
): string | null {
  let above = 0
  for (const section of sections) {
    const at = section.data.findIndex((item) => item.row.isActive)
    if (at !== -1) {
      return above + at + 1 > firstScreen ? section.data[at]!.row.worktreeId : null
    }
    above += section.data.length + 1
  }
  return null
}

/**
 * Opens the list on the active workspace when that starts off screen, before the list is seen. Once per
 * computer: from then on only the person moves it.
 */
export function useActiveWorktreeScroll<T extends WithId, S>(
  hostId: string | undefined,
  sections: readonly (SectionListData<T, S> & { data: readonly T[] })[],
  enabled: boolean
): {
  sectionListRef: React.RefObject<SectionList<T, S> | null>
  onScrollToIndexFailed: (info: ScrollToIndexFailure) => void
  cancelScrollRetry: () => void
  /** The list is still on its way to its first place, so it stays unseen. */
  placing: boolean
} {
  const sectionListRef = useRef<SectionList<T, S>>(null)
  const { height } = useWindowDimensions()
  const [opened, setOpened] = useState<{ hostId?: string; target: string | null } | null>(null)
  if (
    enabled &&
    (opened === null || opened.hostId !== hostId) &&
    sections.some((section) => section.data.length > 0)
  ) {
    const firstScreen = Math.floor((height - CHROME_HEIGHT) / ROW_HEIGHT)
    setOpened({ hostId, target: activeRowBelow(sections, firstScreen) })
  }
  const target = enabled && opened?.hostId === hostId ? (opened?.target ?? null) : null
  const settle = useCallback(
    () => setOpened((last) => (last?.target ? { ...last, target: null } : last)),
    []
  )

  // The list's own commit: an index past its end throws.
  const sectionsRef = useRef(sections)
  useLayoutEffect(() => {
    sectionsRef.current = sections
  }, [sections])
  const missed = useRef(false)
  useEffect(() => {
    if (target === null) {
      return
    }
    const until = Date.now() + PLACE_WITHIN_MS
    let frame = 0
    const place = () => {
      const rowsOf = sectionsRef.current
      const sectionIndex = rowsOf.findIndex(({ data }) =>
        data.some((item) => item.row.worktreeId === target)
      )
      const row = rowsOf[sectionIndex]?.data.findIndex((item) => item.row.worktreeId === target)
      missed.current = false
      if (row !== undefined) {
        sectionListRef.current?.scrollToLocation({
          sectionIndex,
          // Item 0 is the section header.
          itemIndex: row + 1,
          viewPosition: 0.5,
          animated: false
        })
      }
      if (missed.current && Date.now() < until) {
        frame = requestAnimationFrame(place)
      } else {
        settle()
      }
    }
    frame = requestAnimationFrame(place)
    return () => cancelAnimationFrame(frame)
  }, [target, settle])

  const onScrollToIndexFailed = useCallback((info: ScrollToIndexFailure) => {
    missed.current = true
    // An unmeasured row is outside the render window, so move the window there first.
    if (info.averageItemLength > 0) {
      sectionListRef.current
        ?.getScrollResponder()
        ?.scrollTo({ y: info.averageItemLength * info.index, animated: false })
    }
  }, [])

  return {
    sectionListRef,
    onScrollToIndexFailed,
    cancelScrollRetry: settle,
    placing: target !== null
  }
}
