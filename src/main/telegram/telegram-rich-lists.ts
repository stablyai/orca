// Shared list-marker detection and TAB-aware indentation columns for Rich blocks.

export const DIVIDER_RE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
const UNORDERED_ITEM_RE = /^([ \t]*)[-*+]\s+(.+)$/
const ORDERED_ITEM_RE = /^([ \t]*)(\d{1,9})[.)]\s+(.+)$/

/** Expands leading spaces and TABs using 4-column tab stops. */
export function leadingIndent(line: string): number {
  let col = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch !== ' ' && ch !== '\t') {
      break
    }
    col += ch === ' ' ? 1 : 4 - (col % 4)
  }
  return col
}

function columnAt(line: string, end: number): number {
  let col = 0
  for (let i = 0; i < end && i < line.length; i += 1) {
    col += line[i] === '\t' ? 4 - (col % 4) : 1
  }
  return col
}

export function matchListLine(line: string) {
  if (DIVIDER_RE.test(line)) {
    return null
  }
  const u = UNORDERED_ITEM_RE.exec(line)
  if (u) {
    const content = u[2] ?? ''
    return {
      indent: leadingIndent(line),
      contentIndent: columnAt(line, line.length - content.length),
      ordered: false,
      content
    }
  }
  const o = ORDERED_ITEM_RE.exec(line)
  if (!o) {
    return null
  }
  const content = o[3] ?? ''
  return {
    indent: leadingIndent(line),
    contentIndent: columnAt(line, line.length - content.length),
    ordered: true,
    value: Number(o[2]),
    content
  }
}
