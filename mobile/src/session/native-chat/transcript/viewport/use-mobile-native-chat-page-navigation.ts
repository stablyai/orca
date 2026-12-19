import { mobileNativeChatRowViewportTops } from './mobile-native-chat-row-viewport-tops'
import {
  useImperativeHandle,
  useLayoutEffect,
  type Dispatch,
  type Ref,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  useMobileNativeChatPreviousAlign,
  type MobileNativeChatPreviousAlign
} from '../use-mobile-native-chat-previous-align'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import { resetDrawnToTail } from './mobile-native-chat-windowing'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

type Latest = Parameters<typeof useMobileNativeChatPreviousAlign>[0]['latest']

export function useMobileNativeChatPageNavigation<S extends MobileNativeChatScrollNode>({
  ref,
  scroller,
  write,
  notePlace,
  latest,
  setDrawn,
  cancelPreviousAlign,
  touching,
  isFollowing,
  unhold,
  readerScrolledAt
}: {
  ref?: Ref<MobileNativeChatListHandle>
  scroller: () => S | null
  write: (s: S, to: number) => void
  notePlace: (s: S) => void
  latest: Latest
  setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
  cancelPreviousAlign: RefObject<() => void>
  touching: RefObject<boolean>
  isFollowing: () => boolean
  unhold: () => void
  readerScrolledAt: RefObject<number>
}): MobileNativeChatPreviousAlign<S> {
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

  useImperativeHandle(
    ref,
    () => ({
      scrollToEnd: () => {
        align.cancelAlign()
        setDrawn((was) => resetDrawnToTail(was, latest.current.rowKeys.scope))
        const s = scroller()
        if (s) {
          write(s, 0)
        }
        if (!touching.current && isFollowing()) {
          unhold()
        }
      },
      scrollToOffset: ({ offset }) => {
        align.cancelAlign()
        const s = scroller()
        if (s) {
          write(s, offset - (s.scrollHeight - s.clientHeight))
        }
      },
      hasPreviousMessage: align.hasPreviousMessage,
      revealPreviousMessage: align.revealPreviousMessage,
      scrollRowToTop: (key) => {
        const s = scroller()
        const by = s ? mobileNativeChatRowViewportTops(s, [key]).get(key) : undefined
        if (s && by !== undefined) {
          // The tap ended any scroll; growth right after must correct to this row, not re-read a displaced one.
          readerScrolledAt.current = 0
          write(s, s.scrollTop + by)
          notePlace(s)
        }
      }
    }),
    [
      align.cancelAlign,
      setDrawn,
      align.hasPreviousMessage,
      align.revealPreviousMessage,
      scroller,
      write,
      notePlace,
      isFollowing,
      unhold
    ]
  )

  return align
}
