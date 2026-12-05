import type { Translate } from '../../../i18n/mobile-i18n'
import type { TerminalAccessoryKey } from '../../key-input/terminal-accessory-keys'
import { createTerminalKeyChordInput } from '../../key-input/terminal-key-chord-input'
import {
  SPECIAL_KEY_LABELS,
  terminalSpecialKeyAccessibilityLabel
} from '../../key-input/terminal-key-definitions'

const SPECIAL_EDIT_IDS = ['home', 'end', 'pageUp', 'pageDown', 'insert']
const FUNCTION_IDS = Array.from({ length: 12 }, (_, index) => `f${index + 1}`)
const PLAIN = { ctrl: false, alt: false, shift: false }

/** The open keys' Home, End, Page Up, Page Down and Insert, and F1–F12, sent without modifiers. */
export function phoneDockSpecialKeys(t: Translate): {
  edit: TerminalAccessoryKey[]
  function: TerminalAccessoryKey[]
} {
  const key = (id: string): TerminalAccessoryKey => ({
    id,
    label: SPECIAL_KEY_LABELS[id]!,
    bytes: createTerminalKeyChordInput({ key: id, ...PLAIN })!.bytes,
    accessibilityLabel: terminalSpecialKeyAccessibilityLabel(id, t)
  })
  return { edit: SPECIAL_EDIT_IDS.map(key), function: FUNCTION_IDS.map(key) }
}
