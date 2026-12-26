/**
 * Manifest `commands` (Chromium commands.json): each command's shortcut for this platform, in
 * Chrome's string form, and matching against a key event.
 */

import { formatMetaKey } from '#shared/keybindings/formatting'

export type BrowserExtensionCommand = {
  name: string
  description: string
  /** Chrome's form, e.g. "Ctrl+Shift+Y"; on macOS "⇧⌘Y". Empty when none is assigned. */
  shortcut: string
  binding: ParsedShortcut | null
}

export type ParsedShortcut = {
  key: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

type KeyInput = Pick<Electron.Input, 'key' | 'code' | 'control' | 'meta' | 'alt' | 'shift'>

export const EXECUTE_ACTION_COMMANDS = new Set([
  '_execute_action',
  '_execute_browser_action',
  '_execute_page_action'
])

const PLATFORM_KEYS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'mac',
  win32: 'windows',
  linux: 'linux'
}

// Chrome assigns suggested keys to at most four commands.
const MAX_SUGGESTED_SHORTCUTS = 4

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/**
 * "Ctrl+Shift+Y" → modifiers + key. On macOS Chrome reads Ctrl as Command, MacCtrl as Control,
 * and Option as Alt.
 */
export function parseExtensionShortcut(
  shortcut: string,
  platform: NodeJS.Platform
): ParsedShortcut | null {
  const parts = shortcut.split('+').map((part) => part.trim())
  const key = parts.pop()
  if (!key || parts.length === 0) {
    return null
  }
  const parsed: ParsedShortcut = { key, control: false, meta: false, alt: false, shift: false }
  for (const modifier of parts) {
    if (modifier === 'Ctrl') {
      parsed[platform === 'darwin' ? 'meta' : 'control'] = true
    } else if (modifier === 'Command') {
      parsed.meta = true
    } else if (modifier === 'MacCtrl') {
      parsed.control = true
    } else if (modifier === 'Alt' || (modifier === 'Option' && platform === 'darwin')) {
      parsed.alt = true
    } else if (modifier === 'Shift') {
      parsed.shift = true
    } else {
      return null
    }
  }
  // Chrome requires Ctrl/Command/Alt (MacCtrl on mac); Shift alone is not a command.
  return parsed.control || parsed.meta || parsed.alt ? parsed : null
}

const MAC_SYMBOLS: [keyof ParsedShortcut, string][] = [
  ['control', '⌃'],
  ['alt', '⌥'],
  ['shift', '⇧'],
  ['meta', '⌘']
]

function formatShortcut(parsed: ParsedShortcut, platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return `${MAC_SYMBOLS.filter(([flag]) => parsed[flag])
      .map(([, symbol]) => symbol)
      .join('')}${parsed.key}`
  }
  return [
    parsed.control ? 'Ctrl' : '',
    parsed.meta ? formatMetaKey(platform) : '',
    parsed.alt ? 'Alt' : '',
    parsed.shift ? 'Shift' : '',
    parsed.key
  ]
    .filter(Boolean)
    .join('+')
}

export function readBrowserExtensionCommands(
  manifest: Record<string, unknown> | undefined,
  platform: NodeJS.Platform
): BrowserExtensionCommand[] {
  const commands = asRecord(manifest?.commands) ?? {}
  let assigned = 0
  return Object.entries(commands)
    .filter(([name]) => !name.startsWith('_') || EXECUTE_ACTION_COMMANDS.has(name))
    .map(([name, raw]) => {
      const command = asRecord(raw) ?? {}
      const suggested = asRecord(command.suggested_key)
      // Why: Chrome also accepts one string, which is the default for every platform.
      const wanted = suggested
        ? (suggested[PLATFORM_KEYS[platform] ?? ''] ?? suggested.default)
        : command.suggested_key
      const binding =
        typeof wanted === 'string' && assigned < MAX_SUGGESTED_SHORTCUTS
          ? parseExtensionShortcut(wanted, platform)
          : null
      if (binding) {
        assigned++
      }
      return {
        name,
        description:
          typeof command.description === 'string' && !EXECUTE_ACTION_COMMANDS.has(name)
            ? command.description
            : '',
        shortcut: binding ? formatShortcut(binding, platform) : '',
        binding
      }
    })
}

const KEY_ALIASES: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Space: ' ',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight'
}

export function shortcutMatchesInput(
  binding: ParsedShortcut,
  input: KeyInput,
  platform: NodeJS.Platform
): boolean {
  if (
    binding.control !== input.control ||
    binding.meta !== input.meta ||
    binding.alt !== input.alt ||
    binding.shift !== input.shift
  ) {
    return false
  }
  const wanted = KEY_ALIASES[binding.key] ?? binding.key
  if (/^[A-Z]$/.test(wanted) && /^[a-z]$/i.test(input.key)) {
    return input.key.toUpperCase() === wanted
  }
  if (/^[A-Z0-9]$/.test(wanted)) {
    // Option, Shift and non-Latin layouts can hide the shortcut letter or digit.
    return input.code === (/\d/.test(wanted) ? `Digit${wanted}` : `Key${wanted}`)
  }
  return input.key === wanted || producesUsPunctuation(binding.key, input, platform)
}

// Characters the US Comma/Period keys type under Shift, macOS Option, and macOS Option+Shift.
const US_MODIFIED_PUNCTUATION: Partial<
  Record<string, { shift: string; option: string; optionShift: string }>
> = {
  Comma: { shift: '<', option: '≤', optionShift: '¯' },
  Period: { shift: '>', option: '≥', optionShift: '˘' }
}

function producesUsPunctuation(key: string, input: KeyInput, platform: NodeJS.Platform): boolean {
  const typed = US_MODIFIED_PUNCTUATION[key]
  // Why: Electron exposes neither the Windows VKEY nor the unmodified layout character, so accept
  // the physical key only when its character proves a US-style key; other layouts keep key match.
  if (!typed || input.code !== key) {
    return false
  }
  if (input.alt && platform === 'darwin') {
    return input.key === (input.shift ? typed.optionShift : typed.option)
  }
  // Why: off macOS, Alt does not change the character, so Alt+Shift types the same as Shift.
  return input.shift && input.key === typed.shift
}
