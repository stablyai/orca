import { useCallback, useRef, useState } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'

const NONE: readonly number[] = []

/** What the person posted since this list opened, and the ref that scrolls one being sent into view. */
export function useOwnPostsInView(postedIds: readonly number[] = NONE) {
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const [postedBefore] = useState(postedIds.length)
  const ownIds = postedIds.slice(postedBefore)
  // Runs as the row mounts, so once per post; the comment it turns into stays where this one was.
  const pendingRowRef = useCallback((row: HostInstance | null) => {
    const content = scrollRef.current?.getInnerViewRef()
    if (row && content) {
      row.measureLayout(content, (_x, y) => scrollRef.current?.scrollTo({ y, animated: false }))
    }
  }, [])
  return { scrollRef, isOwn: (id: number): boolean => ownIds.includes(id), pendingRowRef }
}
