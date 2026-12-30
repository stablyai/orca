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
  const overInset = useMobileSessionKeyboardLift(bottomInset, columnRef)
  const lift = Math.max(0, overInset - (below - bottomInset))
  const ride = useKeyboardRide(columnRef, { pad: lift, floor: 0, below })
  const toEnd = () => {
    atEnd.current = true
    scrollRef.current?.scrollToEnd({ animated: false })
  }
  const holdEnd = () => {
    if (lift > 0 && atEnd.current) {
      toEnd()
    }
  }
  // A comment that joins the page moves the box within the same frame.
  useLayoutEffect(holdEnd)
  return {
    column: { ref: columnRef, ride },
    /** Before the keyboard comes, so the whole box is what rides it. */
    onCommentFocus: toEnd,
    lift,
    scroll: {
      ref: scrollRef,
      onLayout: holdEnd,
      onContentSizeChange: holdEnd,
      scrollEventThrottle: 100,
      onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
        atEnd.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 2
      }
    }
  }
}
