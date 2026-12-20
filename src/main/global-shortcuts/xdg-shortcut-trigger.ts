import { parseKeybinding } from '../../shared/keybindings/parser'

// XDG shortcut triggers name keys by their xkb keysym (https://specifications.freedesktop.org/shortcuts-spec/).
const KEYSYMS: Record<string, string> = {
  BracketLeft: 'bracketleft',
  BracketRight: 'bracketright',
  Minus: 'minus',
  Underscore: 'underscore',
  Equal: 'equal',
  Plus: 'plus',
  Comma: 'comma',
  Period: 'period',
  Slash: 'slash',
  Backslash: 'backslash',
  Semicolon: 'semicolon',
  Quote: 'apostrophe',
  Backquote: 'grave',
  Enter: 'Return',
  Escape: 'Escape',
  Space: 'space',
  Tab: 'Tab',
  Backspace: 'BackSpace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'Prior',
  PageDown: 'Next',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  NumpadAdd: 'KP_Add',
  NumpadSubtract: 'KP_Subtract'
}

function keysym(key: string): string | null {
  if (/^[A-Z]$/.test(key)) {
    return key.toLowerCase()
  }
  if (/^[0-9]$/.test(key) || /^F([1-9]|1[0-9]|2[0-4])$/.test(key)) {
    return key
  }
  return KEYSYMS[key] ?? null
}

/** A Linux Orca binding ("Ctrl+Shift+D", "Mod+E") as an XDG preferred trigger ("CTRL+SHIFT+d"); null when it has no such form. */
export function toXdgShortcutTrigger(binding: string): string | null {
  const parsed = parseKeybinding(binding)
  if (!parsed || parsed.doubleTapModifier || !parsed.key) {
    return null
  }
  const key = keysym(parsed.key)
  if (!key) {
    return null
  }
  const modifiers = [
    parsed.mod || parsed.control ? 'CTRL' : null,
    parsed.alt ? 'ALT' : null,
    parsed.shift ? 'SHIFT' : null,
    parsed.meta ? 'LOGO' : null
  ].filter((modifier): modifier is string => modifier !== null)
  return [...modifiers, key].join('+')
}
