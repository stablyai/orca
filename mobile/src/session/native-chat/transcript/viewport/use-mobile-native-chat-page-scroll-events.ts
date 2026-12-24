import { useCallback, type RefObject } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import { trackScrollMotion, type ScrollMotion } from './mobile-native-chat-windowing'

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>
type RowBox = ReturnType<MobileNativeChatScrollNode['querySelector']>

export function useMobileNativeChatPageScrollEvents<S extends MobileNativeChatScrollNode>({
  onScroll,
  scroller,
  onEndDistance,
  isFollowing,
  hold,
  unhold,
  notePlace,
  rowBox,
  drawAndFetch,
  sendPin,
  own,
  readerScrolledAt,
  scrollMotion,
  touching
}: {
  onScroll: (event: ScrollEvent) => void
  scroller: () => S | null
  onEndDistance: (distance: number, byReader: boolean) => void
  isFollowing: () => boolean
  hold: () => void
  unhold: () => void
  notePlace: (scroller: S, rows: RowBox) => void
  rowBox: () => RowBox
  drawAndFetch: (scroller: S) => void
  sendPin: { interrupt: () => void; easing: () => boolean }
  own: RefObject<number | null>
  readerScrolledAt: RefObject<number>
  scrollMotion: RefObject<ScrollMotion>
  touching: RefObject<boolean>
}): (event: ScrollEvent) => void {
  return useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScroll(event)
      const s = scroller()
      if (!s) {
        return
      }
      const byReader = own.current === null || Math.abs(s.scrollTop - own.current) >= 1
      // RN Web repeats the last scroll event 100 ms after scrolling stops; keep our write so that repeat is ours too.
      if (byReader) {
        own.current = null
        readerScrolledAt.current = Date.now()
        sendPin.interrupt()
      }
      trackScrollMotion(scrollMotion.current, s.scrollTop, byReader)
      if (byReader || !sendPin.easing()) {
        onEndDistance(Math.max(0, -s.scrollTop), byReader)
      }
      if (isFollowing() && !touching.current) {
        unhold()
      } else if (byReader) {
        hold()
      }
      if (byReader) {
        notePlace(s, rowBox())
      }
      drawAndFetch(s)
    },
    [
      onScroll,
      scroller,
      onEndDistance,
      isFollowing,
      hold,
      unhold,
      notePlace,
      rowBox,
      drawAndFetch,
      sendPin,
      own,
      readerScrolledAt,
      scrollMotion,
      touching
    ]
  )
}
