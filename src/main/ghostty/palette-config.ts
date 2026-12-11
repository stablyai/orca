import type { TerminalColorOverrides } from '../../shared/terminal-themes/terminal-color-overrides'
import { DEFAULT_TERMINAL_THEMES } from '../../shared/terminal-themes/defaults'
import { HEX_COLOR_RE } from '../../shared/color/color-validation'

const PALETTE_INDEX_MAP: Record<number, keyof TerminalColorOverrides> = {
  0: 'black',
  1: 'red',
  2: 'green',
  3: 'yellow',
  4: 'blue',
  5: 'magenta',
  6: 'cyan',
  7: 'white',
  8: 'brightBlack',
  9: 'brightRed',
  10: 'brightGreen',
  11: 'brightYellow',
  12: 'brightBlue',
  13: 'brightMagenta',
  14: 'brightCyan',
  15: 'brightWhite'
}

const GHOSTTY_DEFAULT_COLORS: TerminalColorOverrides =
  DEFAULT_TERMINAL_THEMES['Ghostty Default Style Dark']

// Mirrors Ghostty's std.fmt.parseInt(u8, s, 0): optional sign, decimal or 0x/0o/0b, `_` only between digits.
const PALETTE_INDEX_RE =
  /^([+-]?)(\d(?:[\d_]*\d)?|0x[\da-f](?:[\da-f_]*[\da-f])?|0o[0-7](?:[0-7_]*[0-7])?|0b[01](?:[01_]*[01])?)$/i

export function parseGhosttyPalette(rawValue: string | string[]): TerminalColorOverrides | null {
  const entries = Array.isArray(rawValue) ? rawValue : [rawValue]
  const overrides: Partial<TerminalColorOverrides> = {}
  for (const entry of entries) {
    if (!entry.trim()) {
      // A reset affects the ANSI palette, not separately configured background/cursor colors.
      for (const key of Object.values(PALETTE_INDEX_MAP)) {
        overrides[key] = GHOSTTY_DEFAULT_COLORS[key]
      }
      continue
    }
    const eqIdx = entry.indexOf('=')
    if (eqIdx === -1) {
      continue
    }
    const idxStr = entry.slice(0, eqIdx).trim()
    const color = entry.slice(eqIdx + 1).trim()
    const indexMatch = PALETTE_INDEX_RE.exec(idxStr)
    if (!indexMatch || !HEX_COLOR_RE.test(color)) {
      continue
    }
    const index = Number(indexMatch[2].replaceAll('_', ''))
    // u8 parsing rejects every negative value except zero.
    if (indexMatch[1] === '-' && index !== 0) {
      continue
    }
    const mapped = PALETTE_INDEX_MAP[index]
    if (mapped) {
      overrides[mapped] = color.startsWith('#') ? color : `#${color}`
    }
  }
  if (Object.keys(overrides).length === 0 && entries.length > 0) {
    return null
  }
  return overrides
}
