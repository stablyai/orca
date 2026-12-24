import { mobileNativeChatRowViewportTops } from './mobile-native-chat-row-viewport-tops'
import {
  useCallback,
  useLayoutEffect,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  useMobileNativeChatPreviousAlign,
  type MobileNativeChatPreviousAlign
} from '../use-mobile-native-chat-previous-align'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'

type Latest = Parameters<typeof useMobileNativeChatPreviousAlign>[0]['latest']

export function useMobileNativeChatPageNavigation<S extends MobileNativeChatScrollNode>({
  scroller,
  write,
  notePlace,
  latest,
  setDrawn,
  cancelPreviousAlign,
  readerScrolledAt
}: {
  scroller: () => S | null
  write: (s: S, to: number) => void
  notePlace: (s: S) => void
  latest: Latest
  setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  cancelPreviousAlign: RefObject<() => void>
  readerScrolledAt: RefObject<number>
}): MobileNativeChatPreviousAlign<S> & { scrollRowToTop: (key: string) => void } {
  const align = useMobileNativeChatPreviousAlign({
    scroller,
    write,
    notePlace,
    latest,
    revealUndrawn: (index) => {
      const { keys: drawnKeys, n: count, rowKeys: keysNow } = latest.current
      const firstKey = drawnKeys[index]
      if (firstKey !== undefined) {
        setDrawn({ scope: keysNow.scope, firstKey, count: count - index })
      }
    }
  })
  useLayoutEffect(() => {
    cancelPreviousAlign.current = align.cancelAlign
  }, [align.cancelAlign])

  const scrollRowToTop = useCallback(
    (key: string) => {
      const scrollerNode = scroller()
      const top = scrollerNode
        ? mobileNativeChatRowViewportTops(scrollerNode, [key]).get(key)
        : undefined
      if (scrollerNode && top !== undefined) {
        // Subsequent growth must correct to this row.
        readerScrolledAt.current = 0
        write(scrollerNode, scrollerNode.scrollTop + top)
        notePlace(scrollerNode)
      }
    },
    [notePlace, readerScrolledAt, scroller, write]
  )

  return { ...align, scrollRowToTop }
}
