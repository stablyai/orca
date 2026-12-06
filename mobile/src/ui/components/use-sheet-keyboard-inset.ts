import { useEffect, useState } from 'react'
import { resolveBottomDrawerKeyboardInset } from '../../components/bottom-drawer/bottom-drawer-keyboard-inset'
import { hostOs } from '../../platform/host-os'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'

// How far the open sheet lifts above the soft keyboard; 0 while it is closed.
export function useSheetKeyboardInset(visible: boolean, bottomInset: number): number {
  const [keyboardInset, setKeyboardInset] = useState(0)
  useEffect(() => {
    if (!visible) {
      return
    }
    function apply(keyboardHeight: number): void {
      setKeyboardInset(
        resolveBottomDrawerKeyboardInset({
          keyboardHeight,
          bottomInset: bottomInset,
          fillAvailable: true,
          platform: hostOs()
        })
      )
    }
    const existing = currentSoftKeyboardHeight()
    if (existing > 0) {
      apply(existing)
    }
    const unsubscribe = subscribeSoftKeyboard(
      (keyboardHeight) => apply(keyboardHeight),
      () => setKeyboardInset(0)
    )
    return () => {
      unsubscribe()
      setKeyboardInset(0)
    }
  }, [visible, bottomInset])
  return keyboardInset
}
