import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useWindowDimensions, type GestureResponderEvent, type HostInstance } from 'react-native'
import type { KeyRowTouch } from './use-terminal-key-row-touch'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'

// Held keys in the open keys; the bar holds ↑ ↓, and ⌫ wherever it fits.
const HELD_IDS = ['arrowLeft', 'arrowRight', 'delete', 'backspace']

/**
 * Press ownership for the phone dock's open keys, sharing the bar's keyboard presses and holds. A
 * key that doesn't repeat sends once however it's pressed: a keyboard press at keydown, after which
 * its button's trailing and auto-repeated clicks send nothing, like the bar's held keys. The bar's
 * keyboard hold release also ends such a press whose release is lost (focus moved, or the window
 * blurred), so it can't swallow the next one; it never stops a repeat, having none. A press that
 * outlives its key (closing, or a turn that refits the grids) is ended, so it neither repeats on
 * nor swallows the next press; closing with focus inside hands it to More.
 */
export function usePhoneDockKeyPresses({
  touch,
  keyboardPresses,
  keyboardHold,
  cancelAccessoryRepeat,
  ownsDelete,
  regionRef,
  moreRef
}: {
  touch: KeyRowTouch
  keyboardPresses: ReturnType<typeof useKeyboardButtonPresses>
  keyboardHold: ReturnType<typeof useKeyboardHoldRelease>
  cancelAccessoryRepeat: () => void
  /** ⌫ is in the open keys, not the bar. */
  ownsDelete: boolean
  regionRef: RefObject<unknown>
  moreRef: RefObject<HostInstance | null>
}) {
  const ownsDeleteRef = useRef(ownsDelete)
  // Keyboard presses begun here, which an end must clear too, or they'd swallow the next press.
  const pressedRef = useRef(new Set<string>())
  const dropPress = keyboardHold.drop
  const endPresses = useCallback(() => {
    cancelAccessoryRepeat()
    for (const id of [...HELD_IDS, ...pressedRef.current]) {
      if (id !== 'backspace' || ownsDeleteRef.current) {
        dropPress(id)
      }
    }
    pressedRef.current.clear()
  }, [cancelAccessoryRepeat, dropPress])
  const endPressesRef = useRef(endPresses)
  useLayoutEffect(() => {
    ownsDeleteRef.current = ownsDelete
    endPressesRef.current = endPresses
  })
  const screen = useWindowDimensions()
  const size = `${screen.width}x${screen.height}`
  const sizeRef = useRef(size)
  useEffect(() => {
    if (sizeRef.current !== size) {
      sizeRef.current = size
      endPresses()
    }
  }, [size, endPresses])
  // The field's focus stays put; only focus inside the closing keys moves.
  useLayoutEffect(
    () => () => {
      const region = regionRef.current
      if (
        typeof document !== 'undefined' &&
        region instanceof HTMLElement &&
        region.contains(document.activeElement)
      ) {
        moreRef.current?.focus()
      }
      endPressesRef.current()
    },
    [regionRef, moreRef]
  )
  return (id: string, send: () => void) => ({
    onPressIn: (event: GestureResponderEvent) => {
      touch.arm(id)
      // A keydown starts a keyboard gesture; a touch takes the key over, as on the bar.
      keyboardHold.pressIn(id, event, () => {})
      if (event.type === 'keydown') {
        // As a touch hold does, so this press's end or loss stops no repeat.
        keyboardHold.claim()
        keyboardPresses.start(id)
        pressedRef.current.add(id)
        send()
      }
    },
    onPressOut: (event: GestureResponderEvent) =>
      event.type === 'keyup' ? keyboardHold.end(id, event) : keyboardPresses.release(id),
    onPress: (event: GestureResponderEvent) =>
      touch.fire(id, event, keyboardPresses.isActive(id) ? () => {} : send)
  })
}
