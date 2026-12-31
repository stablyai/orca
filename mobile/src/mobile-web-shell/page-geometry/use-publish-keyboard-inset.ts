import { useEffect, useRef } from 'react'
import {
  keyboardMotionMs,
  keyboardMove,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'

/** Tells the page from the keyboard's own event: the keys already move, and a busy app draws its next frame late. */
export function usePublishKeyboardInset(publish: BridgeHost['publishKeyboardInset']): void {
  const heard = useRef(0)
  useEffect(() => {
    const tell = (height: number) => {
      heard.current = Math.max(0, height)
      publish(heard.current, keyboardMotionMs(), keyboardMove())
    }
    // A new `publish` can lead to a new bridge host.
    tell(heard.current)
    return subscribeSoftKeyboard(tell, () => tell(0))
  }, [publish])
}
