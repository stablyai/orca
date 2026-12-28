import type { MobileSessionGroups } from '../../../session/mobile-session-groups'
import type { Translate } from '../../../i18n/mobile-i18n'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import { createTerminalLiveAccessoryInput } from '../../live-input/terminal-live-accessory-input'

// Fixed on phones, independent of built-in key visibility and order in Settings.
export const PHONE_DOCK_SHORTCUTS = ['C', 'D', 'Z', 'R', 'A', 'E', 'W', 'U', 'L'].map((letter) =>
  TERMINAL_ACCESSORY_KEY_DEFINITIONS.find((key) => key.id === `ctrl${letter}`)!
)

export function phoneDockShortcutLabel(key: TerminalAccessoryKey, t: Translate): string {
  return `${t('session.accessoryKeys.control', 'Control')} ${key.label.slice(-1)}`
}

export function sendPhoneDockShortcut(
  key: TerminalAccessoryKey,
  {
    dockKeys,
    accessorySelection: { prepareAccessoryPress }
  }: Pick<MobileSessionGroups, 'accessorySelection' | 'dockKeys'>
): void {
  dockKeys.takeModifiers()
  void prepareAccessoryPress(createTerminalLiveAccessoryInput(key)).tap()
}
