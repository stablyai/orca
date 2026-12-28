import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'

const COMBINING_MARK_RE = /\p{Mark}/u

export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  syncStart: '\x1b[?2026h',
  syncEnd: '\x1b[?2026l',
  bracketedPasteOn: '\x1b[?2004h',
  bracketedPasteOff: '\x1b[?2004l',
  showCursor: '\x1b[?25h'
} as const

/** Neutralizes all CSI/OSC/DCS/C0/C1 escape sequences and expands tabs before terminal output. */
export function sanitizeTerminalText(text: string, singleLineMode = false): string {
  const normalized = singleLineMode
    ? text.replace(/[\r\n\t]+/g, ' ')
    : text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
  return escapeTerminalControlCharacters(normalized, singleLineMode)
}

export function stripAnsi(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0x1b && text[i + 1] === '[') {
      let j = i + 2
      while (j < text.length && /[0-9;]/.test(text[j])) {
        j += 1
      }
      if (j < text.length && /[A-Za-z]/.test(text[j])) {
        i = j
        continue
      }
    }
    out += text[i]
  }
  return out
}

function charDisplayWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  if (
    code < 0x20 ||
    code === 0x7f ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    code === 0xfeff ||
    COMBINING_MARK_RE.test(ch)
  ) {
    return 0
  }
  const wide =
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      code >= 0x1f300)
  return wide ? 2 : 1
}

export function visibleLength(text: string): number {
  let width = 0
  for (const ch of stripAnsi(text)) {
    width += charDisplayWidth(ch)
  }
  return width
}

export function sliceTailToDisplayWidth(plain: string, maxCols: number): string {
  const chars = [...plain]
  let width = 0
  let start = chars.length
  for (let i = chars.length - 1; i >= 0; i--) {
    const w = charDisplayWidth(chars[i])
    if (width + w > maxCols) {
      break
    }
    width += w
    start = i
  }
  return chars.slice(start).join('')
}

export function countVisualRows(lines: readonly string[], cols: number): number {
  const width = Math.max(1, cols)
  let total = 0
  for (const line of lines) {
    total += Math.max(1, Math.ceil(visibleLength(line) / width))
  }
  return total
}

export function singleLinePreview(text: string, maxLen: number): string {
  const flat = sanitizeTerminalText(text, true).replace(/\s+/g, ' ').trim()
  return flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat
}

export function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') {
    return ''
  }
  const entries = new Map(Object.entries(input))
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt']) {
    const value = entries.get(key)
    if (typeof value === 'string' && value.trim().length > 0) {
      return singleLinePreview(value, 80)
    }
  }
  return ''
}

export function capTailLinesToRows(
  lines: readonly string[],
  cols: number,
  maxRows: number
): string[] {
  const budget = Math.max(1, maxRows)
  const width = Math.max(1, cols)
  const kept: string[] = []
  let used = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const rows = Math.max(1, Math.ceil(visibleLength(lines[i]) / width))
    if (used + rows > budget) {
      if (kept.length === 0) {
        kept.push(
          `…${sliceTailToDisplayWidth(stripAnsi(lines[i]), Math.max(1, budget * width - 1))}`
        )
      }
      break
    }
    kept.push(lines[i])
    used += rows
  }
  return kept.toReversed()
}
