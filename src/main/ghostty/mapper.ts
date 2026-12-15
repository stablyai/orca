import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { TerminalColorOverrides } from '../../shared/terminal-themes/terminal-color-overrides'
import { HEX_COLOR_RE } from '../../shared/color/color-validation'
import { parsePaddingValue, parseStrictInt } from './numeric-config-values'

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

// Mirrors Ghostty's std.fmt.parseInt(u8, s, 0): optional sign, decimal or 0x/0o/0b, `_` only between digits.
const PALETTE_INDEX_RE =
  /^([+-]?)(\d(?:[\d_]*\d)?|0x[\da-f](?:[\da-f_]*[\da-f])?|0o[0-7](?:[0-7_]*[0-7])?|0b[01](?:[01_]*[01])?)$/i

type FieldAssignment = { key: keyof GlobalSettings; value: unknown }

// Mirrors Ghostty's cli.args.parseBool, which also reads 1/t/T and 0/f/F.
const GHOSTTY_BOOLEANS = new Map([
  ['1', true],
  ['t', true],
  ['T', true],
  ['true', true],
  ['0', false],
  ['f', false],
  ['F', false],
  ['false', false]
])

// Accepts `background-blur` (bool, radius, macos-glass-*) and its legacy `background-blur-radius` spelling.
function mapGhosttyBackgroundBlur(v: string): FieldAssignment | null {
  const enabled = GHOSTTY_BOOLEANS.get(v)
  const radius = enabled === undefined ? parseStrictInt(v) : Number(enabled)
  if (v.startsWith('macos-glass-') || (radius !== null && radius > 0)) {
    return { key: 'windowMaterial', value: 'blur' }
  }
  return radius === 0 ? { key: 'windowMaterial', value: 'translucent' } : null
}

// Repeated font-family is a fallback list whose first entry is primary; `""` resets the list.
function activeGhosttyFontFamilies(rawValue: string | string[]): string[] {
  const entries = Array.isArray(rawValue) ? rawValue : [rawValue]
  return entries.slice(entries.findLastIndex((entry) => entry.trim().length === 0) + 1)
}

type FieldResult =
  | FieldAssignment
  | FieldAssignment[]
  | { colorOverrides: Partial<TerminalColorOverrides> }
  | null

const normalizeHex = (v: string): string => (v.startsWith('#') ? v : `#${v}`)

type FieldParser = (value: string, rawValue: string | string[]) => FieldResult

const ghosttyBooleanField =
  (key: keyof GlobalSettings): FieldParser =>
  (v) => {
    const value = GHOSTTY_BOOLEANS.get(v)
    return value === undefined ? null : { key, value }
  }

const GHOSTTY_BOOLEAN_FIELD_PARSERS: Record<string, FieldParser> = {
  'mouse-hide-while-typing': ghosttyBooleanField('terminalMouseHideWhileTyping'),
  'cursor-style-blink': ghosttyBooleanField('terminalCursorBlink'),
  'focus-follows-mouse': ghosttyBooleanField('terminalFocusFollowsMouse'),
  // Ghostty shows the desktop through background-opacity either way; blur only adds the filter.
  'background-blur': mapGhosttyBackgroundBlur,
  'background-blur-radius': mapGhosttyBackgroundBlur
}

// Ghostty reads a line without `=` as a value-less flag, which sets these bool-typed keys to true.
export const GHOSTTY_BARE_TRUE_KEYS: ReadonlySet<string> = new Set(
  Object.keys(GHOSTTY_BOOLEAN_FIELD_PARSERS)
)

<<<<<<< HEAD
export function mapGhosttyToTopo(
=======
// A blank value resets these keys to Ghostty's default; their parsers map it to that default.
const GHOSTTY_BLANK_RESETS_TO_DEFAULT: ReadonlySet<string> = new Set([
  'background-opacity',
  'unfocused-split-opacity'
])

export function mapGhosttyToOrca(
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  parsed: Record<string, string | string[]>,
  isMacOS = process.platform === 'darwin'
): {
  diff: Partial<GlobalSettings>
  unsupportedKeys: string[]
} {
  const diff: Partial<GlobalSettings> = {}
  const unsupportedKeys: string[] = []
  const colorOverrides: TerminalColorOverrides = {}

  const FIELD_PARSERS: Record<string, FieldParser> = {
    ...GHOSTTY_BOOLEAN_FIELD_PARSERS,

    'macos-option-as-alt': (v) => {
      if (!isMacOS) {
        return null
      }
      if (v === 'true' || v === 'on') {
        return { key: 'terminalMacOptionAsAlt', value: 'true' }
      }
      if (v === 'false' || v === 'off') {
        return { key: 'terminalMacOptionAsAlt', value: 'false' }
      }
      if (v === 'left' || v === 'right') {
        return { key: 'terminalMacOptionAsAlt', value: v }
      }
      return null
    },

    'background-opacity': (v) => {
      const num = v.trim() ? Number(v) : 1
      return Number.isFinite(num) && num >= 0 && num <= 1
        ? { key: 'terminalBackgroundOpacity', value: num }
        : null
    },

    background: (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return { colorOverrides: { background: normalizeHex(v) } }
    },

    foreground: (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return { colorOverrides: { foreground: normalizeHex(v) } }
    },

    'cursor-color': (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return { colorOverrides: { cursor: normalizeHex(v) } }
    },

    'selection-background': (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return { colorOverrides: { selectionBackground: normalizeHex(v) } }
    },

    'selection-foreground': (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return { colorOverrides: { selectionForeground: normalizeHex(v) } }
    },

    palette: (_v, rawValue) => {
      const entries = Array.isArray(rawValue) ? rawValue : [rawValue]
      const overrides: Partial<TerminalColorOverrides> = {}
      for (const entry of entries) {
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
          overrides[mapped] = normalizeHex(color)
        }
      }
      if (Object.keys(overrides).length === 0 && entries.length > 0) {
        return null
      }
      return { colorOverrides: overrides }
    },

    'split-divider-color': (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return [
        { key: 'terminalDividerColorDark', value: normalizeHex(v) },
        { key: 'terminalDividerColorLight', value: normalizeHex(v) }
      ]
    },

    'unfocused-split-opacity': (v) => {
      const num = v.trim() ? Number(v) : 0.7
      return Number.isFinite(num)
        ? { key: 'terminalInactivePaneOpacity', value: Math.min(1, Math.max(0.15, num)) }
        : null
    },

    'window-padding-x': (v) => {
      const num = parsePaddingValue(v)
      if (num === null) {
        return null
      }
      return { key: 'terminalPaddingX', value: num }
    },

    'window-padding-y': (v) => {
      const num = parsePaddingValue(v)
      if (num === null) {
        return null
      }
      return { key: 'terminalPaddingY', value: num }
    },

    // Pixel offsets need rendered cell height; accept percentages only within Topo's [1, 3] line-height range.
    'adjust-cell-height': (v) => {
      const match = /^\+?(\d+(?:\.\d+)?)%$/.exec(v.trim())
      if (!match) {
        return null
      }
      const percent = Number(match[1])
      const rawLineHeight = 1 + percent / 100
      if (rawLineHeight > 3) {
        return null
      }
      const lineHeight = Math.round(100 + percent) / 100
      return { key: 'terminalLineHeight', value: lineHeight }
    },

    'cursor-text': (v) => {
      if (!HEX_COLOR_RE.test(v)) {
        return null
      }
      return { colorOverrides: { cursorAccent: normalizeHex(v) } }
    },

    'cursor-opacity': (v) => {
      const num = Number(v)
      if (!Number.isFinite(num) || num < 0 || num > 1) {
        return null
      }
      return { key: 'terminalCursorOpacity', value: num }
    },

    'font-family': (_v, rawValue) => {
      const primary = activeGhosttyFontFamilies(rawValue)[0]
      return primary ? { key: 'terminalFontFamily', value: primary } : null
    },

    'font-size': (v) => {
      const num = Number(v)
      if (!Number.isFinite(num) || num <= 0) {
        return null
      }
      return { key: 'terminalFontSize', value: num }
    },

    'font-weight': (v) => {
      const num = Number(v)
      if (!Number.isFinite(num) || num < 100 || num > 900) {
        return null
      }
      return { key: 'terminalFontWeight', value: num }
    },

    'cursor-style': (v) => {
      if (v !== 'bar' && v !== 'block' && v !== 'underline') {
        return null
      }
      return { key: 'terminalCursorStyle', value: v }
    },

    'middle-click-action': (v) => {
      if (v !== 'primary-paste' && v !== 'ignore') {
        return null
      }
      return { key: 'primarySelectionMiddleClickPaste', value: v === 'primary-paste' }
    }
  }

  for (const [key, rawValue] of Object.entries(parsed)) {
    const value = Array.isArray(rawValue) ? (rawValue.at(-1) ?? '') : rawValue

    // Ghostty lists word members; xterm lists separators, so importing unchanged would invert the meaning.
    if (key === 'selection-word-chars') {
      unsupportedKeys.push(key)
      continue
    }

    // xterm has no bold-color theme slot, so report this unsupported rather than implying success.
    if (key === 'bold-color') {
      unsupportedKeys.push(key)
      continue
    }

    if (!value.trim() && !GHOSTTY_BLANK_RESETS_TO_DEFAULT.has(key)) {
      unsupportedKeys.push(key)
      continue
    }

    const parser = FIELD_PARSERS[key]
    if (!parser) {
      unsupportedKeys.push(key)
      continue
    }

    const result = parser(value, rawValue)
    if (result === null) {
      unsupportedKeys.push(key)
      continue
    }

    // Topo preserves only whether blur is enabled; boolean spellings such as `1` carry no radius.
    if (
      (key === 'background-blur' || key === 'background-blur-radius') &&
      !GHOSTTY_BOOLEANS.has(value) &&
      (parseStrictInt(value) ?? 0) > 0
    ) {
      unsupportedKeys.push(`${key} (radius value not preserved)`)
    }

    // Topo stores one terminal font, so Ghostty's fallback fonts are dropped.
    if (key === 'font-family' && activeGhosttyFontFamilies(rawValue).length > 1) {
      unsupportedKeys.push(`${key} (fallback fonts not preserved)`)
    }

    if (Array.isArray(result)) {
      for (const entry of result) {
        // Why: TypeScript's strict assignment checking for Partial<T>[K] requires
        // a cast because GlobalSettings has no index signature.
        diff[entry.key] = entry.value as never
      }
    } else if ('colorOverrides' in result) {
      Object.assign(colorOverrides, result.colorOverrides)
    } else {
      diff[result.key] = result.value as never
    }
  }

  if (Object.keys(colorOverrides).length > 0) {
    diff.terminalColorOverrides = colorOverrides
  }

  return { diff, unsupportedKeys }
}
