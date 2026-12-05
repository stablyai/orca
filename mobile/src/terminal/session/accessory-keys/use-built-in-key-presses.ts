import { useCallback, useRef } from 'react'
import type { GestureResponderEvent } from 'react-native'
import { TERMINAL_ACCESSORY_REPEAT_DELAY_MS } from '../../key-input/terminal-accessory-repeat'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { isAccessibilityClick, type KeyRowTouch } from './use-terminal-key-row-touch'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import { NO_HOLD_STOP, releaseKeyLease, type KeyLease } from './placed-key'

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>
// A held key's prepared sender, owned by the control that pressed it (null for an unplaced control).
type OwnedPress = { lease: KeyLease | null; press: PreparedPress }

const SENT_AT_KEYDOWN: PreparedPress = { tap: async () => false, hold: () => NO_HOLD_STOP }

/**
 * Press handling for the bar's, the row's and the open keys' built-in keys: a key fires on release;
 * ⌫ and the arrows repeat while held. A placed control passes its lease: once it has left, its late
 * handlers do nothing, and it only ever uses or drops the sender it prepared itself.
 */
export function useBuiltInKeyPresses({
  phoneBar,
  canSend,
  touch,
  keyboardPresses,
  keyboardHold,
  prepare
}: {
  /** The phone bar's keys are page buttons whose keyboard press sends at keydown. */
  phoneBar: boolean
  canSend: boolean
  touch: KeyRowTouch
  keyboardPresses: ReturnType<typeof useKeyboardButtonPresses>
  keyboardHold: ReturnType<typeof useKeyboardHoldRelease>
  prepare: (key: TerminalAccessoryKey) => PreparedPress
}) {
  const accessoryPresses = useRef(new Map<string, OwnedPress>())
  const retireHeld = keyboardHold.retire
  // A key's control left (⌫ refit, a turn, a closing row): end exactly what that control started,
  // in the commit that removed it, and nothing a newer control of that key started.
  const retire = useCallback(
    (lease: KeyLease) => {
      releaseKeyLease(lease)
      if (accessoryPresses.current.get(lease.id)?.lease === lease) {
        accessoryPresses.current.delete(lease.id)
      }
      retireHeld(lease.id)
    },
    [retireHeld]
  )
  // The open keys pass their own touch.
  const pressProps = (
    key: TerminalAccessoryKey,
    keyTouch: KeyRowTouch = touch,
    lease: KeyLease | null = null
  ) => {
    const placed = () => lease === null || lease.live
    const ownPress = () => {
      const owned = accessoryPresses.current.get(key.id)
      return owned?.lease === lease ? owned.press : undefined
    }
    const dropOwnPress = () => {
      if (accessoryPresses.current.get(key.id)?.lease === lease) {
        accessoryPresses.current.delete(key.id)
      }
    }
    // Kept through the clicks a held <button> gets, until this control's next hold or removal.
    const holding = (stop: () => void) => {
      if (lease) {
        lease.stopHold = stop
      }
    }
    return {
      disabled: !canSend,
      onPressIn: (event: GestureResponderEvent) => {
        if (!placed()) {
          return
        }
        keyTouch.arm(key.id)
        if (lease) {
          lease.armedOn = keyTouch
        }
        if (!key.repeatable) {
          return
        }
        const prepared = prepare(key)
        accessoryPresses.current.set(key.id, { lease, press: prepared })
        keyboardHold.pressIn(key.id, event, dropOwnPress)
        if (event.type === 'keydown') {
          if (phoneBar) {
            keyboardPresses.start(key.id)
          }
          holding(prepared.hold(TERMINAL_ACCESSORY_REPEAT_DELAY_MS))
        }
      },
      onPressOut: (event: GestureResponderEvent) => {
        if (placed() && key.repeatable) {
          keyboardHold.end(key.id, event)
        }
      },
      onPress: (event: GestureResponderEvent) => {
        if (!placed()) {
          return
        }
        // Accessibility clicks have no touch-down to prepare a sender. A phone bar key's keyboard press
        // sent at keydown, and its <button>'s clicks must not send again.
        const prepared = keyboardPresses.isActive(key.id)
          ? SENT_AT_KEYDOWN
          : (key.repeatable && !isAccessibilityClick(event) && ownPress()) || prepare(key)
        dropOwnPress()
        if (lease) {
          lease.armedOn = null
        }
        keyTouch.fire(key.id, event, () => void prepared.tap())
      },
      onLongPress: key.repeatable
        ? () => {
            if (placed() && keyTouch.stillArmed(key.id)) {
              keyboardHold.claim()
              const stop = ownPress()?.hold()
              if (stop) {
                holding(stop)
              }
            }
          }
        : undefined,
      delayLongPress: TERMINAL_ACCESSORY_REPEAT_DELAY_MS
    }
  }
  return { pressProps, retire }
}

export type BuiltInKeyPresses = ReturnType<typeof useBuiltInKeyPresses>
