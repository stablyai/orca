import { Keyboard, type GestureResponderEvent } from 'react-native'

// Past a tap's drift, about where a browser takes a touch for a scroll.
const DRAG_SLOP_PX = 10

type ListWheelEvent = {
  currentTarget: unknown
  target: unknown
  nativeEvent: Pick<WheelEvent, 'deltaX' | 'deltaY'>
}

let start: { x: number; y: number } | null = null

/** On iPad a list can sit beside someone else's field, like the terminal's, which keeps its keyboard. */
function typesBeside(list: unknown): boolean {
  if (!document.activeElement || !(list instanceof Element)) {
    return false
  }
  const field = document.activeElement.getBoundingClientRect()
  const { left, right } = list.getBoundingClientRect()
  return field.right <= left || field.left >= right
}

/** react-native-web's own on-drag hides the keyboard on any scroll, even the one a search causes by shortening its list. */
export function dragDismissesKeyboard(onDrag?: () => void) {
  const dragged = (list: unknown) => {
    onDrag?.()
    if (!typesBeside(list)) {
      Keyboard.dismiss()
    }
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
    onTouchMove: ({ currentTarget, nativeEvent: { touches } }: GestureResponderEvent) => {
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
        dragged(currentTarget)
      }
    },
    onWheel: ({ currentTarget, target, nativeEvent: { deltaX, deltaY } }: ListWheelEvent) => {
      if (target !== document.activeElement && Math.abs(deltaY) > Math.abs(deltaX)) {
        dragged(currentTarget)
      }
    }
  }
}
