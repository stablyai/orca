import { formatKeybindingList } from '../../shared/keybindings/formatting'
import { parseKeybinding } from '../../shared/keybindings/parser'

type ShortcutHintMenuItemFields = Pick<
  Electron.MenuItemConstructorOptions,
  'label' | 'accelerator' | 'registerAccelerator'
>

const ELECTRON_KEY_TOKENS: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Underscore: '_',
  Equal: '=',
  Plus: 'Plus',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub'
}

function toMenuAccelerator(binding: string, platform: NodeJS.Platform): string | null {
  const parsed = parseKeybinding(binding)
  if (!parsed || parsed.doubleTapModifier || !parsed.key) {
    return null
  }
  const parts: string[] = []
  const isMac = platform === 'darwin'
  if (parsed.control || (parsed.mod && !isMac)) {
    parts.push('Ctrl')
  }
  if (parsed.meta || (parsed.mod && isMac)) {
    parts.push(isMac ? 'Cmd' : 'Super')
  }
  if (parsed.alt) {
    parts.push('Alt')
  }
  if (parsed.shift) {
    parts.push('Shift')
  }
  parts.push(ELECTRON_KEY_TOKENS[parsed.key] ?? parsed.key)
  return parts.join('+')
}

/** Window shortcuts own the key unless the menu explicitly registers it. */
export function appMenuShortcutHint(
  label: string,
  bindings: readonly string[],
  platform: NodeJS.Platform,
  registerAccelerator = false
): ShortcutHintMenuItemFields {
  if (platform === 'darwin' && !registerAccelerator) {
    return bindings.length > 0
      ? { label: `${label}\t${formatKeybindingList(bindings, platform)}` }
      : { label }
  }
  // Chromium's views menus draw a label tab as a literal arrow (#34491); show the first binding natively instead.
  const accelerator = bindings
    .map((binding) => toMenuAccelerator(binding, platform))
    .find((value) => value !== null)
  if (accelerator) {
    return { label, accelerator, registerAccelerator }
  }
  return bindings.length
    ? { label: `${label} (${formatKeybindingList(bindings, platform)})` }
    : { label }
}
