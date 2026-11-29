import { useRef } from 'react'
import type { GestureResponderEvent } from 'react-native'
import { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'
import { TERMINAL_ACCESSORY_REPEAT_DELAY_MS } from '../../key-input/terminal-accessory-repeat'
import { terminalAccessoryKeyAccessibilityLabel } from '../../key-input/terminal-key-definitions'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import {
  AGENT_SMART_KEY_STEP_MS,
  type AgentSmartKey
} from '../../../../../src/shared/terminal/input/agent-smart-keys'
import { isAccessibilityClick, type useTerminalKeyRowTouch } from './use-terminal-key-row-touch'

type PreparedPress = ReturnType<MobileSessionController['prepareAccessoryPress']>
type KeyRowTouch = ReturnType<typeof useTerminalKeyRowTouch>

// How the key row's keys send: the phone's rows and the wide row press through the same path.
export function useTerminalDockKeyPresses(controller: MobileSessionController, touch: KeyRowTouch) {
  const t = useMobileTranslation()
  const { canSend, stopAccessoryRepeat, prepareAccessoryPress, dockKeys } = controller
  const accessoryPresses = useRef(new Map<string, PreparedPress>())
  const sendKeyLabel = (label: string) =>
    t('session.accessoryKeys.sendKey', 'Send {{label}}', { label })
  // Held Shift, Ctrl or Alt turn a key into its combo and are used up when it sends; keys that take none send as they are.
  const prepareBuiltInPress = (key: TerminalAccessoryKey): PreparedPress => {
    const chord = dockKeys.chordInput(key.id)
    const press = prepareAccessoryPress(chord ?? createTerminalLiveAccessoryInput(key))
    const takeChord = () => {
      if (chord) {
        dockKeys.takeModifiers()
      }
    }
    return {
      tap: () => {
        takeChord()
        return press.tap()
      },
      hold: (firstRepeatDelayMs) => {
        takeChord()
        press.hold(firstRepeatDelayMs)
      }
    }
  }
  // Later writes belong to the same press, so a scroll after release mustn't drop them; a tab switch does.
  const sendSmartKey = (key: AgentSmartKey) => {
    const handle = controller.activeHandleRef.current
    void (async () => {
      for (const [index, bytes] of key.writes.entries()) {
        if (index > 0) {
          await new Promise((resolve) => setTimeout(resolve, AGENT_SMART_KEY_STEP_MS))
        }
        if (controller.activeHandleRef.current !== handle) {
          return
        }
        if (!(await prepareAccessoryPress({ bytes }).tap())) {
          return
        }
      }
    })()
  }
  // A key fires on release; ⌫ and the arrows repeat while held.
  const builtInPressProps = (key: TerminalAccessoryKey) => ({
    disabled: !canSend,
    onPressIn: (event: GestureResponderEvent) => {
      touch.arm(key.id)
      if (!key.repeatable) {
        return
      }
      const prepared = prepareBuiltInPress(key)
      accessoryPresses.current.set(key.id, prepared)
      if (event.type === 'keydown') {
        prepared.hold(TERMINAL_ACCESSORY_REPEAT_DELAY_MS)
      }
    },
    onPressOut: () => {
      if (key.repeatable) {
        stopAccessoryRepeat()
      }
    },
    onPress: (event: GestureResponderEvent) => {
      // Accessibility clicks have no touch-down to prepare a sender.
      const prepared =
        (key.repeatable && !isAccessibilityClick(event) && accessoryPresses.current.get(key.id)) ||
        prepareBuiltInPress(key)
      accessoryPresses.current.delete(key.id)
      touch.fire(key.id, event, () => void prepared.tap())
    },
    onLongPress: key.repeatable
      ? () => {
          if (touch.stillArmed(key.id)) {
            accessoryPresses.current.get(key.id)?.hold()
          }
        }
      : undefined,
    delayLongPress: TERMINAL_ACCESSORY_REPEAT_DELAY_MS,
    // A web <button> clicks on Enter keydown as well, which would send a held key twice.
    accessibilityRole: key.repeatable ? undefined : ('button' as const),
    accessibilityLabel: terminalAccessoryKeyAccessibilityLabel(key, t) ?? sendKeyLabel(key.label)
  })
  return { sendKeyLabel, sendSmartKey, builtInPressProps }
}
