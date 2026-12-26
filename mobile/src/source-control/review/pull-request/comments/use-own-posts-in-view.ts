import { useCallback, useRef, useState } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'

const NONE: readonly number[] = []

/** What the person posted since this list opened, and the ref that scrolls the newest one's row into view. */
export function useOwnPostsInView(postedIds: readonly number[] = NONE) {
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const [postedBefore] = useState(postedIds.length)
  const ownIds = postedIds.slice(postedBefore)
  const newest = ownIds.at(-1)
  const scrolledTo = useRef<number | undefined>(undefined)
  const scrollToRow = useCallback(
    (row: HostInstance | null) => {
      const content = scrollRef.current?.getInnerViewRef()
      // Once per post: a list that reloads later must not jump back to it.
      if (row && content && scrolledTo.current !== newest) {
        scrolledTo.current = newest
        row.measureLayout(content, (_x, y) => scrollRef.current?.scrollTo({ y, animated: false }))
      }
    },
    [newest]
  )
  return {
    scrollRef,
    isOwn: (id: number): boolean => ownIds.includes(id),
    rowRef: (id: number) => (id === newest ? scrollToRow : undefined)
  }
}
