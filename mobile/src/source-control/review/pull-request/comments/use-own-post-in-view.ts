import { useRef, useState } from 'react'
import type { LayoutChangeEvent, ScrollViewInstance } from 'react-native'

/** Scrolls a list of posts to the person's own new one, which arrives as its last entry. */
export function useOwnPostInView(ids: readonly string[], lastId: string | undefined) {
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const beforePost = useRef<ReadonlySet<string> | null>(null)
  const [before, setBefore] = useState<ReadonlySet<string> | null>(null)
  return {
    scrollRef,
    /** Whether an entry arrived after the person's first post here. */
    isSincePost: (id: string): boolean => before !== null && !before.has(id),
    send: async (post: () => Promise<boolean>): Promise<boolean> => {
      const shown = new Set(ids)
      beforePost.current = shown
      const sent = await post()
      if (sent) {
        setBefore((held) => held ?? shown)
      } else {
        beforePost.current = null
      }
      return sent
    },
    onLastLayout: ({ nativeEvent }: LayoutChangeEvent): void => {
      if (lastId !== undefined && beforePost.current?.has(lastId) === false) {
        beforePost.current = null
        scrollRef.current?.scrollTo({ y: nativeEvent.layout.y, animated: false })
      }
    }
  }
}
