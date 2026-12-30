import { Keyboard, type GestureResponderEvent } from 'react-native'

// Past a tap's drift, about where a browser takes a touch for a scroll.
const DRAG_SLOP_PX = 10

let start: { x: number; y: number } | null = null

/** react-native-web's own on-drag hides the keyboard on any scroll, even the one a search causes by shortening its list. */
export function dragDismissesKeyboard(onDrag?: () => void) {
  const dragged = () => {
    onDrag?.()
    Keyboard.dismiss()
  }
  return {
    onTouchStart: ({ nativeEvent: { target, touches } }: GestureResponderEvent) => {
      // A drag in the field being typed in scrolls its text.
      const typing: unknown = document.activeElement
      start =
        touches.length === 1 && target !== typing
          ? { x: touches[0].pageX, y: touches[0].pageY }
          : null
    },
    onTouchMove: ({ nativeEvent: { touches } }: GestureResponderEvent) => {
      if (!start) {
        return
      }
      const dx = Math.abs(touches[0].pageX - start.x)
      const dy = Math.abs(touches[0].pageY - start.y)
      if (Math.max(dx, dy) < DRAG_SLOP_PX) {
        return
      }
      start = null
      if (dy > dx) {
        dragged()
      }
    },
    onWheel: dragged
  }
}
