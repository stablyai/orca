import { useEffect, useRef, useState } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import {
  PHONE_BAR_GAP,
  PHONE_BAR_KEY_PADDING,
  PHONE_BAR_KEY_SIZE,
  PHONE_BAR_PADDING
} from './terminal-dock-styles'

/**
 * Whether Paste ↑ ↓ ⌫ Enter More all fit the bar as full-size keys. Every key but Enter is an icon
 * or arrow at 48 pt; Enter's word is measured, not assumed, since the page build can't shrink a label
 * to fit (it cuts it short with an ellipsis), so a large text size has to leave ⌫ in ⋯ instead.
 */
export function phoneBarFitsDelete(barWidth: number, enterTextWidth: number): boolean {
  const enterKeyWidth = Math.max(PHONE_BAR_KEY_SIZE, enterTextWidth + 2 * PHONE_BAR_KEY_PADDING)
  const needed = 2 * PHONE_BAR_PADDING + 5 * PHONE_BAR_GAP + 5 * PHONE_BAR_KEY_SIZE + enterKeyWidth
  return barWidth >= needed
}

/**
 * ⌫ joins the phone bar while it fits and lives in the open keys under More (or ⋯) otherwise.
 * Enter's word is measured from a hidden copy that nothing on the bar changes, and the bar spans
 * the dock, so neither measurement depends on the answer: it settles on the first layout and
 * changes only when the width or text do.
 */
export function usePhoneBarDeleteFit(
  cancelAccessoryRepeat: () => void,
  endKeyboardPress: (id: string) => void
) {
  // Unmeasured, ⌫ shows: most phones fit it, so they never see the bar change on mount.
  const [barWidth, setBarWidth] = useState<number | null>(null)
  const [enterTextWidth, setEnterTextWidth] = useState(0)
  const showDelete = barWidth === null || phoneBarFitsDelete(barWidth, enterTextWidth)
  // ⌫ moving between the bar and the open keys mid-hold (a turn or a text size change) never gets
  // its release, whichever way it moves. This one answer places it, so it shows in exactly one.
  const shownRef = useRef(showDelete)
  useEffect(() => {
    if (shownRef.current !== showDelete) {
      shownRef.current = showDelete
      cancelAccessoryRepeat()
      endKeyboardPress('backspace')
    }
  }, [showDelete, cancelAccessoryRepeat, endKeyboardPress])
  return {
    showDelete,
    onBarLayout: (event: LayoutChangeEvent) => setBarWidth(event.nativeEvent.layout.width),
    onEnterLayout: (event: LayoutChangeEvent) => setEnterTextWidth(event.nativeEvent.layout.width)
  }
}
