import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, type GestureResponderEvent, type ViewStyle } from 'react-native'

// RNW holds a press past contextmenu only with onLongPress; body user-select:none stops touchcancel
export function keepHeldPressThroughLongPress(): void {}

// A finger drifting on a held button must not pan the page: the browser would cancel the touch.
export const heldPressStyle: ViewStyle & { touchAction: 'none' } = { touchAction: 'none' }

// The page presses in at touch down, so a brush of a hold-to-talk mic would open the microphone.
export const heldPressDelay = Platform.OS === 'web' ? { delayPressIn: 100 } : undefined

// A context menu can take the mouseup. End only the mic's own mouse press.
export function useHeldPressMenu(enabled: boolean, keepField: (node: unknown) => void) {
  const [menuKey, setMenuKey] = useState(0)
  const mouse = useRef<HTMLElement | null>(null)
  const point = useRef<{ pageX: number; pageY: number } | null>(null)
  const refocus = useRef(false)
  const ref = useCallback(
    (node: unknown) => {
      keepField(node)
      if (refocus.current && node instanceof HTMLElement) {
        refocus.current = false
        if (document.activeElement === document.body) {
          node.focus({ preventScroll: true })
        }
      }
    },
    [keepField]
  )
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return
    }
    point.current = null
    const end = (event: MouseEvent) => {
      if (!mouse.current || (event.type === 'mouseup' && event.button !== 0)) {
        return
      }
      if (event.type === 'contextmenu') {
        // Unmount releases the press without coordinates. Keep the hit test over Cancel.
        point.current = { pageX: event.pageX, pageY: event.pageY }
        refocus.current = document.activeElement === mouse.current
        setMenuKey((key) => key + 1)
      }
      mouse.current = null
    }
    document.addEventListener('mouseup', end, true)
    document.addEventListener('dragstart', end, true)
    document.addEventListener('contextmenu', end, true)
    return () => {
      mouse.current = null
      document.removeEventListener('mouseup', end, true)
      document.removeEventListener('dragstart', end, true)
      document.removeEventListener('contextmenu', end, true)
    }
  }, [enabled, menuKey])
  const capture = (event: GestureResponderEvent) => {
    mouse.current =
      'type' in event.nativeEvent &&
      event.nativeEvent.type === 'mousedown' &&
      event.currentTarget instanceof HTMLElement
        ? event.currentTarget
        : null
    return false
  }
  const releaseEvent = (event: GestureResponderEvent) => {
    mouse.current = null
    return point.current ? { nativeEvent: point.current } : event
  }
  return {
    menuKey,
    ref,
    releaseEvent,
    capture: enabled && typeof document !== 'undefined' ? capture : undefined
  }
}
