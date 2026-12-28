import { useEffect, useState } from 'react'
import type { ViewStyle } from 'react-native'

// RNW holds a press past contextmenu only with onLongPress; body user-select:none stops touchcancel
export function keepHeldPressThroughLongPress(): void {}

// A finger drifting on a held button must not pan the page: the browser would cancel the touch.
export const heldPressStyle: ViewStyle & { touchAction: 'none' } = { touchAction: 'none' }

/** A key for a button that refuses to end a held press. A context menu can take the mouseup, so one
 *  opened during a mouse press changes the key: the remount ends the press. */
export function useHeldPressMenuKey(enabled: boolean): number {
  const [menus, setMenus] = useState(0)
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return
    }
    let mousePress = false
    const onPointer = (event: MouseEvent) => {
      if (event.type === 'contextmenu') {
        if (mousePress) {
          setMenus((count) => count + 1)
        }
      } else if (event.button === 0) {
        // mousedown, not pointerType: a pen can press through mouse events too.
        mousePress = event.type === 'mousedown'
      }
    }
    const types = ['pointerdown', 'mousedown', 'mouseup', 'contextmenu'] as const
    // Capture: a disabled button stops the event.
    types.forEach((type) => document.addEventListener(type, onPointer, true))
    return () => types.forEach((type) => document.removeEventListener(type, onPointer, true))
  }, [enabled])
  return menus
}
