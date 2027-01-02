import { parseKeybinding } from '#shared/keybindings/parser'

export type GlobalShortcutApi = {
  register: (accelerator: string, callback: () => void) => boolean
  unregister: (accelerator: string) => void
}

const MODIFIER_KEYS = new Set([
  'mod',
  'ctrl',
  'control',
  'cmd',
  'command',
  'meta',
  'super',
  'alt',
  'option',
  'shift'
])

const ELECTRON_KEY_ALIASES: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Underscore: '_'
}

/**
 * Converts an Orca keybinding chord (e.g. `Mod+E`) to an Electron `globalShortcut`
 * accelerator string, or `null` when the binding cannot be registered globally
 * (empty, modifier-only, or double-tap gestures).
 */
export function toElectronAccelerator(
  binding: string,
  platform: NodeJS.Platform = process.platform
): string | null {
  const trimmed = binding.trim()
  if (!trimmed || trimmed.includes(' ') || trimmed.toLowerCase().startsWith('double:')) {
    return null
  }
  const parsed = parseKeybinding(trimmed)
  if (parsed?.doubleTapModifier) {
    return null
  }

  const rawParts = trimmed
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  if (rawParts.length === 0) {
    return null
  }

  const modifiers: string[] = []
  let key: string | null = null

  for (const part of rawParts) {
    const lower = part.toLowerCase()
    if (lower === 'mod') {
      modifiers.push('CommandOrControl')
    } else if (lower === 'ctrl' || lower === 'control') {
      modifiers.push('Control')
    } else if (lower === 'cmd' || lower === 'command' || lower === 'meta' || lower === 'super') {
      modifiers.push(platform === 'darwin' ? 'Command' : 'Super')
    } else if (lower === 'alt' || lower === 'option') {
      modifiers.push('Alt')
    } else if (lower === 'shift') {
      modifiers.push('Shift')
    } else if (!MODIFIER_KEYS.has(lower)) {
      if (key !== null) {
        return null
      }
      key = ELECTRON_KEY_ALIASES[part] ?? (part.length === 1 ? part.toUpperCase() : part)
    }
  }

  if (!key) {
    return null
  }

  return [...modifiers, key].join('+')
}

/**
 * Resolves the first registerable global Electron accelerator from the user's
 * `voice.dictation` keybinding list, falling back to `Mod+E` when unset.
 */
export function resolveGlobalDictationAccelerator(
  bindings: readonly string[] | undefined,
  platform: NodeJS.Platform = process.platform
): string | null {
  const candidates = bindings === undefined ? ['Mod+E'] : bindings
  for (const binding of candidates) {
    const accelerator = toElectronAccelerator(binding, platform)
    if (accelerator) {
      return accelerator
    }
  }
  return null
}

export type GlobalDictationShortcutController = {
  sync: (options: { enabled: boolean; accelerator: string | null }) => boolean
  getRegisteredAccelerator: () => string | null
  dispose: () => void
}

/**
 * Manages the lifecycle of a single Electron `globalShortcut` registration
 * for system-wide voice dictation.
 */
export function createGlobalDictationShortcutController(deps: {
  globalShortcut: GlobalShortcutApi
  onTrigger: () => void
}): GlobalDictationShortcutController {
  let registered: string | null = null

  const unregisterCurrent = (): void => {
    if (!registered) {
      return
    }
    const prev = registered
    registered = null
    try {
      deps.globalShortcut.unregister(prev)
    } catch {
      // Ignore errors during teardown/unregistration.
    }
  }

  return {
    sync({ enabled, accelerator }) {
      const next = enabled && accelerator ? accelerator : null
      if (next === registered) {
        return registered !== null
      }

      unregisterCurrent()
      if (!next) {
        return false
      }

      try {
        const ok = deps.globalShortcut.register(next, deps.onTrigger)
        if (ok) {
          registered = next
          return true
        }
      } catch {
        // Invalid accelerator or OS registration failure.
      }
      return false
    },
    getRegisteredAccelerator: () => registered,
    dispose: unregisterCurrent
  }
}
