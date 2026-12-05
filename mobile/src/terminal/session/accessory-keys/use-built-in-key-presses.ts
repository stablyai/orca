import { useRef } from 'react'
import type { GestureResponderEvent } from 'react-native'
import { TERMINAL_ACCESSORY_REPEAT_DELAY_MS } from '../../key-input/terminal-accessory-repeat'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { isAccessibilityClick, type KeyRowTouch } from './use-terminal-key-row-touch'
import type { useKeyboardButtonPresses } from './use-keyboard-button-presses'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import type { KeyLease } from './placed-key'

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>

const NO_STOP = () => {}
export const SENT_AT_KEYDOWN: PreparedPress = { tap: async () => false, hold: () => NO_STOP }

/** One press of one placed control: the sender it prepared and the hold it started, if any. */
type ControlPress = {
  prepared: PreparedPress
  /** A touch or mouse press, whose long press may hold; a keyboard press holds at keydown. */
  pointer: boolean
  hold: (firstRepeatDelayMs?: number) => void
  /** Ends this press's own hold, and nothing a later press of any key started. */
  stop: () => void
}

function startPress(prepared: PreparedPress, pointer: boolean): ControlPress {
  let stopOwnHold = NO_STOP
  return {
    prepared,
    pointer,
    hold: (firstRepeatDelayMs) => {
      stopOwnHold = prepared.hold(firstRepeatDelayMs)
    },
    stop: () => stopOwnHold()
  }
}

/**
 * Press handling for the built-in keys of the toolbar, its D-pad, the tablet row and the ⋯ sheet's
 * row: a key fires on release; ⌫ and the arrows repeat while held. Each placed control keeps its
 * press state under its lease's token, so a removed control's late handlers do nothing and two
 * controls showing one key never use or end each other's presses. The key's id is read only for
 * what it sends.
 */
export function useBuiltInKeyPresses({
  phoneBar,
  canSend,
  touch,
  keyboardPresses,
  keyboardHold,
  prepare
}: {
  /** The phone toolbar's keys are page buttons whose keyboard press sends at keydown. */
  phoneBar: boolean
  canSend: boolean
  touch: KeyRowTouch
  keyboardPresses: ReturnType<typeof useKeyboardButtonPresses>
  keyboardHold: ReturnType<typeof useKeyboardHoldRelease>
  prepare: (key: TerminalAccessoryKey) => PreparedPress
}) {
  const presses = useRef(new Map<string, ControlPress>())
  // A control left, in the commit that removed it: end exactly what its presses started, before
  // any late timer or event can reach it. Every step is keyed by its token, so repeating is safe.
  const retire = (token: string) => {
    presses.current.get(token)?.stop()
    presses.current.delete(token)
    touch.disarm(token)
    keyboardHold.retire(token)
  }
  const pressProps = (key: TerminalAccessoryKey, lease: KeyLease) => {
    const { token } = lease
    return {
      disabled: !canSend,
      onPressIn: (event: GestureResponderEvent) => {
        if (!lease.live) {
          return
        }
        touch.arm(token)
        if (!key.repeatable) {
          return
        }
        const keydown = event.type === 'keydown'
        const press = startPress(prepare(key), !keydown)
        presses.current.set(token, press)
        const forget = () => {
          if (presses.current.get(token) === press) {
            presses.current.delete(token)
          }
        }
        keyboardHold.pressIn(token, event, forget, press.stop)
        if (keydown) {
          if (phoneBar) {
            keyboardPresses.start(token)
          }
          press.hold(TERMINAL_ACCESSORY_REPEAT_DELAY_MS)
        }
      },
      onPressOut: (event: GestureResponderEvent) => {
        if (lease.live && key.repeatable) {
          keyboardHold.end(token, event)
        }
      },
      onPress: (event: GestureResponderEvent) => {
        if (!lease.live) {
          return
        }
        // Accessibility clicks have no touch-down to prepare a sender. A toolbar key's keyboard
        // press sent at keydown, and its <button>'s clicks must not send again.
        const prepared = keyboardPresses.isActive(token)
          ? SENT_AT_KEYDOWN
          : (key.repeatable &&
              !isAccessibilityClick(event) &&
              presses.current.get(token)?.prepared) ||
            prepare(key)
        presses.current.delete(token)
        touch.fire(token, event, () => void prepared.tap())
      },
      onLongPress: key.repeatable
        ? () => {
            // Only this control's own touch press holds: a keyboard press that took the control
            // over already holds, and a long press never takes that hold from it.
            const press = presses.current.get(token)
            if (lease.live && touch.stillArmed(token) && press?.pointer) {
              press.hold()
            }
          }
        : undefined,
      delayLongPress: TERMINAL_ACCESSORY_REPEAT_DELAY_MS
    }
  }
  return { pressProps, retire }
}

export type BuiltInKeyPresses = ReturnType<typeof useBuiltInKeyPresses>
