import { useCallback, useRef, useState } from 'react'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type {
  BotItemActivityScrollView,
  useBotItemActivityFollow
} from './use-bot-item-activity-follow'

// Whether the item page's own title has scrolled out of view, so the header can take it, and a way back
// to the top. Only crossing that line sets state; the page remounts per item, so a stepped-to item
// starts in the top state.
export function useBotItemPageTitleScroll(jump: ReturnType<typeof useBotItemActivityFollow>) {
  const [away, setAway] = useState(false)
  const awayNow = useRef(false)
  const titleBottom = useRef(Number.POSITIVE_INFINITY)
  const scrollView = useRef<BotItemActivityScrollView | null>(null)
  const attach = jump.ref
  const ref = useCallback(
    (node: BotItemActivityScrollView | null) => {
      scrollView.current = node
      attach(node)
    },
    [attach]
  )
  const follow = jump.onScroll
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      follow(event)
      const next = event.nativeEvent.contentOffset.y > titleBottom.current
      if (next !== awayNow.current) {
        awayNow.current = next
        setAway(next)
      }
    },
    [follow]
  )
  const releaseFollow = jump.tail.releaseFollow
  const scrollToTop = useCallback(() => {
    releaseFollow()
    scrollView.current?.scrollTo({ y: 0, animated: true })
  }, [releaseFollow])
  // The title is the head's first line and the head the content's first child, so this is its bottom edge.
  const onTitleLayout = useCallback((event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout
    titleBottom.current = y + height
  }, [])
  return { away, list: scrollView, ref, onScroll, scrollToTop, onTitleLayout }
}
