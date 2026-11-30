import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useWindowDimensions, type GestureResponderEvent, type HostInstance } from 'react-native'
import type { KeyRowTouch } from './use-terminal-key-row-touch'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'

// Held keys in the open keys; the bar holds ↑ ↓, and ⌫ wherever it fits.
const HELD_IDS = ['arrowLeft', 'arrowRight', 'delete', 'backspace']

/**
 * Press ownership for the phone dock's open keys, sharing the bar's keyboard presses. A key that
 * doesn't repeat sends once however it's pressed: a keyboard press at keydown, after which its
 * button's trailing and auto-repeated clicks send nothing, like the bar's held keys. A press that
 * outlives its key (closing, or a turn that refits the grids) is ended, so it neither repeats on
 * nor swallows the next press; closing with focus inside hands it to More.
 */
export function usePhoneDockKeyPresses({
  touch,
  keyboardPresses,
  cancelAccessoryRepeat,
  ownsDelete,
  regionRef,
  moreRef
}: {
  touch: KeyRowTouch
  keyboardPresses: ReturnType<typeof useKeyboardButtonPresses>
  cancelAccessoryRepeat: () => void
  /** ⌫ is in the open keys, not the bar. */
  ownsDelete: boolean
  regionRef: RefObject<unknown>
  moreRef: RefObject<HostInstance | null>
}) {
  const ownsDeleteRef = useRef(ownsDelete)
  // Keyboard presses begun here, which an end must clear too, or they'd swallow the next press.
  const pressedRef = useRef(new Set<string>())
  const endKeyboardPress = keyboardPresses.end
  const endPresses = useCallback(() => {
    cancelAccessoryRepeat()
    for (const id of [...HELD_IDS, ...pressedRef.current]) {
      if (id !== 'backspace' || ownsDeleteRef.current) {
        endKeyboardPress(id)
      }
    }
    pressedRef.current.clear()
  }, [cancelAccessoryRepeat, endKeyboardPress])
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
      if (event.type === 'keydown') {
        keyboardPresses.start(id)
        pressedRef.current.add(id)
        send()
      }
    },
    onPressOut: () => keyboardPresses.release(id),
    onPress: (event: GestureResponderEvent) =>
      touch.fire(id, event, keyboardPresses.isActive(id) ? () => {} : send)
  })
}
