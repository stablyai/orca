const COMMAND_MOVE_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End'])
// Single non-Latin letter or mark (e.g. Thai ื/่ on KeyN/KeyJ) outside Latin/Inherited/Common.
const NON_LATIN_KEY_CHAR = /^[\p{L}\p{M}]$/u
const SKIP_FALLBACK_SCRIPT = /[\p{Script=Latin}\p{Script=Inherited}\p{Script=Common}]/u

export type CommandVimKey = 'n' | 'j' | 'p' | 'k'

type CommandHighlightKeyEvent = {
  key: string
  code?: string
  ctrlKey: boolean
  altKey?: boolean
  shiftKey?: boolean
  getModifierState?: (key: 'AltGraph') => boolean
}

/**
 * The lowercase cmdk vim navigation key (`n`/`j`/`p`/`k`) a keydown resolves to, or `null`.
 * Matches `config/patches/cmdk@1.1.1.patch` (`orcaCmdkKey`): literal `n`/`j`/`p`/`k` with Ctrl,
 * or physical `KeyN`/`KeyJ`/`KeyP`/`KeyK` when a non-Latin character is typed with Ctrl (without
 * Shift or Alt/AltGr).
 */
export function commandVimKeyFromEvent(event: CommandHighlightKeyEvent): CommandVimKey | null {
  if (!event.ctrlKey) {
    return null
  }
  if (event.key === 'n' || event.key === 'j' || event.key === 'p' || event.key === 'k') {
    return event.key
  }
  if (event.altKey || event.shiftKey || event.getModifierState?.('AltGraph')) {
    return null
  }
  if (!NON_LATIN_KEY_CHAR.test(event.key) || SKIP_FALLBACK_SCRIPT.test(event.key)) {
    return null
  }
  const code = event.code ?? ''
  if (!code.startsWith('Key') || code.length !== 4) {
    return null
  }
  const letter = code.slice(3).toLowerCase()
  return letter === 'n' || letter === 'j' || letter === 'p' || letter === 'k' ? letter : null
}

/** Keys cmdk moves the highlight with (arrows, Home/End, and Ctrl+N/J/P/K including non-Latin layouts). */
export function isCommandHighlightKey(event: CommandHighlightKeyEvent): boolean {
  return COMMAND_MOVE_KEYS.has(event.key) || commandVimKeyFromEvent(event) !== null
}
