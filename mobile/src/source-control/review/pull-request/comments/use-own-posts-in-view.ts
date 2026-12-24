import { useCallback, useRef, useState } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'

const NONE: readonly number[] = []

/** What the person posted since this list opened, and the ref that scrolls the newest one's row into view. */
export function useOwnPostsInView(postedIds: readonly number[] = NONE) {
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const [postedBefore] = useState(postedIds.length)
  const ownIds = postedIds.slice(postedBefore)
  const scrollToRow = useCallback((row: HostInstance | null) => {
    const content = scrollRef.current?.getInnerViewRef()
    if (row && content) {
      row.measureLayout(content, (_x, y) => scrollRef.current?.scrollTo({ y, animated: false }))
    }
  }, [])
  return {
    scrollRef,
    isOwn: (id: number): boolean => ownIds.includes(id),
    rowRef: (id: number) => (id === ownIds.at(-1) ? scrollToRow : undefined)
  }
}
