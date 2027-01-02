import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import { Keyboard } from 'react-native'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'

/**
 * For a sheet with `onLeave`: as it starts to leave, by any way out, it lets go of the focus and runs
 * that. From then on it neither follows the keyboard nor takes the focus back from under a tap.
 */
export function useFocusHandBack(
  visible: boolean,
  onLeave: (() => void) | undefined,
  onDismissChange: ((dismissing: boolean) => void) | undefined
) {
  // From a dismissal until `visible` turns false, the sheet is already on its way out.
  const [dismissing, setDismissing] = useState(false)
  const handsBack = onLeave !== undefined
  const leaving = handsBack && (dismissing || !visible)
  const onDismissing = useCallback(
    (next: boolean) => {
      setDismissing(next)
      onDismissChange?.(next)
    },
    [onDismissChange]
  )
  const leave = useEffectEvent(() => {
    Keyboard.dismiss()
    onLeave?.()
  })
  useEffect(() => {
    if (leaving) {
      leave()
    }
  }, [leaving])
  const keepFocus = useKeyboardPersistingTaps('always')
  return {
    leaving,
    onDismissChange: handsBack || onDismissChange ? onDismissing : undefined,
    rootProps: leaving ? { ref: keepFocus } : null
  }
}
