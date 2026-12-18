import { formatKeybindingList } from '../../shared/keybindings/formatting'
import { platformModifiers } from '../../shared/keybindings/matching-key'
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
  const { control, meta, alt, shift } = platformModifiers(parsed, platform)
  if (control) {
    parts.push('Ctrl')
  }
  if (meta) {
    parts.push(platform === 'darwin' ? 'Cmd' : 'Super')
  }
  if (alt) {
    parts.push('Alt')
  }
  if (shift) {
    parts.push('Shift')
  }
  parts.push(ELECTRON_KEY_TOKENS[parsed.key] ?? parsed.key)
  return parts.join('+')
}

export function menuAccelerators(bindings: readonly string[], platform: NodeJS.Platform): string[] {
  const accelerators = bindings.map((binding) => toMenuAccelerator(binding, platform))
  return [...new Set(accelerators.filter((value) => value !== null))]
}

/** Display only. Window shortcuts own the key. */
export function appMenuShortcutHint(
  label: string,
  bindings: readonly string[],
  platform: NodeJS.Platform
): ShortcutHintMenuItemFields {
  if (!bindings.length) {
    return { label }
  }
  // Chromium views draw a label tab as a literal arrow (#34491). Show the first binding natively.
  if (platform !== 'darwin') {
    const [accelerator] = menuAccelerators(bindings, platform)
    if (accelerator) {
      return { label, accelerator, registerAccelerator: false }
    }
  }
  const hint = formatKeybindingList(bindings, platform)
  return { label: platform === 'darwin' ? `${label}\t${hint}` : `${label} (${hint})` }
}
