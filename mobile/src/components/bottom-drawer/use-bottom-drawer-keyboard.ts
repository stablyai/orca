import { useEffect, useLayoutEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useSharedValue, withTiming } from 'react-native-reanimated'
import { hostOs } from '../../platform/host-os'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'
import type { KeyboardMove } from '../motion/AutoHeight'
import { bottomDrawerKeyboardFollow } from './bottom-drawer-keyboard-follow'
import { resolveBottomDrawerKeyboardInset } from './bottom-drawer-keyboard-inset'

const DOWN: { move: KeyboardMove; cleared: number } = {
  move: { inset: 0, timing: null },
  cleared: 0
}

/**
 * Keeps a sheet over the keyboard. `lift` is how far it holds the sheet up now and `move` where that
 * ends. `cleared` is what the content is laid out clear of: rising keys cover the sheet's foot before
 * the content gives up that room, so nothing on it goes before they are there.
 */
export function useBottomDrawerKeyboard({
  follows,
  bottomInset,
  fillAvailable
}: {
  follows: boolean
  bottomInset: number
  fillAvailable: boolean
}) {
  const lift = useSharedValue(0)
  const [{ move, cleared }, setKeyboard] = useState(DOWN)

  // Use keyboard seam events: iOS Modal ignores KAV and Android useAnimatedKeyboard needs adjustNothing; page seam uses shell measurements.
  useEffect(() => {
    if (!follows) {
      return undefined
    }
    // Null duration: a seed for a keyboard already up, which lands at once.
    const go = (inset: number, duration: number | null) => {
      const timing = duration === null ? null : bottomDrawerKeyboardFollow(duration)
      setKeyboard((now) => ({
        move: { inset, timing },
        cleared: timing === null ? inset : Math.min(now.cleared, inset)
      }))
    }
    const insetFor = (keyboardHeight: number) =>
      resolveBottomDrawerKeyboardInset({
        keyboardHeight,
        bottomInset,
        fillAvailable,
        platform: hostOs()
      })

    // Seed fill sheets (autoFocus may precede listeners) and page sheets (focus moving under an open IME sends no event); native content sheets own a Modal window, where stale metrics would stick.
    if (fillAvailable || Platform.OS === 'web') {
      const existing = currentSoftKeyboardHeight()
      if (existing > 0) {
        go(insetFor(existing), null)
      }
    }

    const unsubscribe = subscribeSoftKeyboard(
      (height, duration) => go(insetFor(height), duration),
      (duration) => go(0, duration)
    )
    return () => {
      unsubscribe()
      setKeyboard(DOWN)
    }
  }, [follows, bottomInset, fillAvailable])

  // With the commit that gives the content its room back, so the sheet's top moves only once.
  useLayoutEffect(() => {
    const { inset, timing } = move
    lift.value = timing === null ? inset : withTiming(inset, timing)
    const land = () =>
      setKeyboard((now) =>
        now.move === move && now.cleared !== inset ? { move, cleared: inset } : now
      )
    const landed = setTimeout(land, timing?.duration ?? 0)
    return () => clearTimeout(landed)
  }, [lift, move])

  return { lift, move, cleared }
}
