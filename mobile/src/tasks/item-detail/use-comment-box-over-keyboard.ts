import { useLayoutEffect, useRef } from 'react'
import type {
  HostInstance,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollViewInstance
} from 'react-native'
import { useKeyboardRide } from '../../components/motion/keyboard-ride'
import { useMobileSessionKeyboardLift } from '../../terminal/session/input-controls/use-mobile-session-keyboard-lift'

/**
 * The comment box ends the page's scroll, so the page rides the keyboard at its end and stays there
 * while the text above the box, or the room it has, changes. `below` is the bar under the scroll.
 */
export function useCommentBoxOverKeyboard(below: number, bottomInset: number) {
  const columnRef = useRef<HostInstance>(null)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const atEnd = useRef(false)
  // A sent comment, or the word that it was refused, moves the box with the keyboard down too.
  const justSent = useRef(false)
  const overInset = useMobileSessionKeyboardLift(bottomInset, columnRef)
  const lift = overInset > 0 ? Math.max(0, overInset - (below - bottomInset)) : 0
  const isUp = lift > 0
  // Ahead of the ride, so the whole box is what rides the keys.
  useLayoutEffect(() => {
    if (isUp) {
      atEnd.current = true
      scrollRef.current?.scrollToEnd({ animated: false })
    }
  }, [isUp])
  const ride = useKeyboardRide(columnRef, { pad: lift, floor: 0, below })
  const holdEnd = () => {
    if ((isUp || justSent.current) && atEnd.current) {
      scrollRef.current?.scrollToEnd({ animated: false })
    }
  }
  // A comment that joins the page, or goes back in the box, moves the box within the same frame.
  // A microtask, as the box grows to its words only after this effect.
  useLayoutEffect(() => queueMicrotask(holdEnd))
  return {
    column: { ref: columnRef, ride },
    lift,
    onSend: () => {
      justSent.current = true
    },
    scroll: {
      ref: scrollRef,
      onTouchStart: () => {
        justSent.current = false
      },
      onLayout: holdEnd,
      onContentSizeChange: holdEnd,
      scrollEventThrottle: 1,
      onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
        atEnd.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 2
      }
    }
  }
}
