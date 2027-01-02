import {
  useCallback,
  useImperativeHandle,
  type Dispatch,
  type Ref,
  type RefObject,
  type SetStateAction
} from 'react'
import type { MobileNativeChatScrollNode } from './mobile-native-chat-reading-place'
import type {
  MobileNativeChatPinScroller,
  MobileNativeChatSendPin
} from './mobile-native-chat-send-pin'
import type { MobileNativeChatRowSlide } from './mobile-native-chat-row-slide'
import { resetDrawnToTail } from './mobile-native-chat-windowing'
import type { MobileNativeChatDrawn } from './use-mobile-native-chat-place-keeper'
import type { MobileNativeChatCommittedWindow } from './use-mobile-native-chat-send-pin'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

/** The page list's handle: end-anchored offsets, and jumps to the end that the send pin can ease. */
export function useMobileNativeChatPageListHandle<
  S extends MobileNativeChatScrollNode & MobileNativeChatPinScroller
>(
  ref: Ref<MobileNativeChatListHandle>,
  args: {
    scroller: () => S | null
    write: (s: S, to: number) => void
    sendPin: MobileNativeChatSendPin<S>
    onEndDistance: (fromEnd: number, byReader: boolean) => void
    latest: RefObject<MobileNativeChatCommittedWindow>
    setDrawn: Dispatch<SetStateAction<MobileNativeChatDrawn>>
    touching: RefObject<boolean>
    isFollowing: () => boolean
    unhold: () => void
    redraw: () => void
    notePlace: (s: S) => void
    slide: MobileNativeChatRowSlide
    drawAndFetch: (s: S, freshTail: boolean) => void
    /** Going to the end ends a status-bar tap's trip to the top. */
    topTrip: { cancel: () => void; placeAfterLayout: (s: S) => boolean }
  }
): {
  /** Before rows open, fold or leave: notes where the reader sees each one, and returns their scroller. */
  markRows: () => S | null
} {
  const { scroller, write, sendPin, latest, setDrawn, touching, isFollowing, unhold, redraw } = args
  const { drawAndFetch, notePlace, onEndDistance, slide, topTrip } = args
  const markRows = useCallback(() => {
    const s = scroller()
    if (s) {
      // Text that grew since the last paint is put in place only before the next one, and would be marked out of place.
      slide.layout(() => drawAndFetch(s, topTrip.placeAfterLayout(s)))
      slide.mark()
    }
    return s
  }, [drawAndFetch, scroller, slide, topTrip])
  useImperativeHandle(ref, () => {
    const toEnd = (eased: boolean) => {
      sendPin.interrupt()
      topTrip.cancel()
      const { rowKeys, keys, first, last, n } = latest.current
      const pinned = sendPin.pinnedRow()
      // The room below a pinned row is measured from it, so a jump must not undraw that row.
      if (pinned === null || last < n || !keys.includes(pinned, first)) {
        setDrawn((was) => resetDrawnToTail(was, rowKeys.scope))
      }
      const s = scroller()
      if (s && eased) {
        sendPin.easeToEnd(s)
      } else if (s) {
        write(s, 0)
      }
      if (!touching.current && isFollowing()) {
        unhold()
      }
    }
    return {
      scrollToEnd: () => toEnd(false),
      easeToEnd: () => toEnd(true),
      expectSentRow: () => sendPin.expect(),
      forgetSentRow: () => sendPin.forget('failed'),
      keepPlaceOnSend: () => {
        sendPin.forget('keep-place')
        if (sendPin.interrupt()) {
          const s = scroller()
          if (s) {
            onEndDistance(Math.max(0, -s.scrollTop), false)
            slide.still(() => notePlace(s))
          }
        }
      },
      sentRowAnswered: (messageId) => {
        // If its row already left, there may be no other change to lay out.
        if (
          sendPin.answered(messageId) &&
          latest.current.keys.lastIndexOf(sendPin.pinnedRow() ?? '') < 0
        ) {
          redraw()
        }
      },
      fromEnd: () => {
        const s = scroller()
        return s && Math.max(0, -s.scrollTop)
      },
      notePlace: () => {
        const s = scroller()
        if (s) {
          slide.still(() => notePlace(s))
        }
      },
      markRows,
      scrollToOffset: ({ offset }) => {
        const s = scroller()
        if (s) {
          write(s, offset - (s.scrollHeight - s.clientHeight))
        }
      }
    }
  }, [
    isFollowing,
    latest,
    markRows,
    notePlace,
    onEndDistance,
    redraw,
    scroller,
    sendPin,
    setDrawn,
    slide,
    topTrip,
    touching,
    unhold,
    write
  ])
  return { markRows }
}
