import { hasByteOrderMark } from '../../../../../../shared/text/byte-order-mark'
import type { ParsedIpynb } from './ipynb-parse'

// Only walk text already validated by JSON.parse. Re-encoding an untouched number can round it.
const PRIMITIVE = /[^,\s}\]]+/y
const STRUCTURE = /["{}[\]]/g
// Bound backtracking storage even for a stream with millions of escaped quotes.
const STRING_CHUNK = /[^"\\]*(?:\\.[^"\\]*){0,256}/y

// Run through short stream lines in batches. Long escape sequences fall back to afterString.
const STRING_ITEMS = /(?:\s*"[^"\\]*(?:\\.[^"\\]*){0,8}",?){1,128}/y

function skipSpace(text: string, start: number): number {
  while (text.charCodeAt(start) <= 32) {
    start++
  }
  return start
}

function advance(pattern: RegExp, text: string, start: number): number {
  pattern.lastIndex = start
  if (!pattern.test(text)) {
    throw new Error('Invalid notebook JSON token')
  }
  return pattern.lastIndex
}

function afterString(text: string, start: number): number {
  let quote = text.indexOf('"', start + 1)
  for (let i = 0; i < 4 && quote !== -1; i++) {
    if (text[quote - 1] !== '\\') {
      return quote + 1
    }
    if (text[quote - 2] === '\\') {
      break
    }
    quote = text.indexOf('"', quote + 1)
  }
  let position = start + 1
  while (position < text.length) {
    const end = advance(STRING_CHUNK, text, position)
    if (text[end] === '"') {
      return end + 1
    }
    if (end <= position) {
      break
    }
    position = end
  }
  throw new Error('Unterminated notebook string')
}

function afterValue(text: string, start: number): number {
  if (text[start] === '"') {
    return afterString(text, start)
  }
  if (text[start] !== '[' && text[start] !== '{') {
    return advance(PRIMITIVE, text, start)
  }
  let depth = 1
  STRUCTURE.lastIndex = start + 1
  while (STRUCTURE.test(text)) {
    const token = text[STRUCTURE.lastIndex - 1]
    if (token === '"') {
      const end = afterString(text, STRUCTURE.lastIndex - 1)
      STRING_ITEMS.lastIndex = end + 1
      STRUCTURE.lastIndex =
        text[end] === ',' && STRING_ITEMS.test(text) ? STRING_ITEMS.lastIndex : end
    } else if (token === '[' || token === '{') {
      depth++
    } else if (--depth === 0) {
      return STRUCTURE.lastIndex
    }
  }
  throw new Error('Unterminated notebook value')
}

type Value = { end: number; text: string | null }
type EncodedObject = { end: number; text: string }
type Change = string | null | ((start: number, depth: number) => Value)
type Members = Record<string, Change>
type CellEdit = Record<string, unknown> | 'clear'
export type CellEdits = Map<number, CellEdit>
type FormatValue = (value: unknown) => string

export function editIpynbJson(
  notebook: ParsedIpynb,
  edits: CellEdits,
  reorder?: (cells: string[], format: FormatValue) => void,
  minor?: number
): string {
  const text = notebook.sourceText
  const begin = skipSpace(text, hasByteOrderMark(text) ? 1 : 0)
  const layout = /^\{(\r?\n)([ \t]{0,10})/.exec(text.slice(begin, begin + 16))
  const eol = layout?.[1] ?? ''
  const indent = layout?.[2] ?? ''
  const lines: string[] = []
  const line = (depth: number): string => (lines[depth] ??= eol + indent.repeat(depth))
  const format = (value: unknown, depth: number): string => {
    if (value === null) {
      return 'null'
    }
    if (Array.isArray(value) && value.length === 0) {
      return '[]'
    }
    const json = JSON.stringify(value, null, indent)
    return json.includes('\n') ? json.replaceAll('\n', line(depth)) : json
  }

  function nextMember(end: number): number {
    const next = skipSpace(text, end)
    return text[next] === ',' ? skipSpace(text, next + 1) : next
  }

  function object(start: number, patch: Members, depth: number): EncodedObject {
    const space = line(depth + 1)
    const keys = Object.keys(patch)
    const positions: number[] = []
    const fields: string[] = []
    let removed = false
    let pos = skipSpace(text, start + 1)
    while (text[pos] !== '}') {
      const keyStart = pos
      const keyEnd = afterString(text, pos)
      const rawKey = text.slice(pos + 1, keyEnd - 1)
      const key: string = rawKey.includes('\\') ? JSON.parse(text.slice(pos, keyEnd)) : rawKey
      const valueStart = skipSpace(text, skipSpace(text, keyEnd) + 1)
      const index = keys.indexOf(key)
      if (index !== -1) {
        const change = patch[key]
        const updated =
          typeof change === 'function'
            ? change(valueStart, depth + 1)
            : { end: afterValue(text, valueStart), text: change }
        // JSON.parse uses the last occurrence of a duplicate key.
        const fieldIndex = (positions[index] ??= fields.length)
        if (updated.text === null) {
          removed = true
          fields[fieldIndex] = ''
        } else {
          fields[fieldIndex] = text.slice(keyStart, valueStart) + updated.text
        }
        pos = updated.end
      } else {
        pos = afterValue(text, valueStart)
        fields.push(text.slice(keyStart, pos))
      }
      pos = nextMember(pos)
    }
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const change = patch[key]
      if (positions[i] !== undefined || change === null) {
        continue
      }
      const updated = typeof change === 'function' ? change(-1, depth + 1).text : change
      if (updated !== null) {
        fields.push(`${JSON.stringify(key)}: ${updated}`)
      }
    }
    const kept = removed ? fields.filter(Boolean) : fields
    const joined = kept.length ? space + kept.join(`,${space}`) + line(depth) : ''
    return { end: pos + 1, text: `{${joined}}` }
  }

  function keepOrDefault(test: (token: string) => boolean, fallback: string): Change {
    return (start) => {
      const end = start < 0 ? 0 : afterValue(text, start)
      return { end, text: start >= 0 && test(text[start]) ? text.slice(start, end) : fallback }
    }
  }

  function clearLanguage(start: number, depth: number): Value {
    if (text[start] !== '{') {
      return { end: start < 0 ? 0 : afterValue(text, start), text: '{}' }
    }
    return object(
      start,
      {
        vscode: (pos, d) => {
          if (pos < 0) {
            return { end: 0, text: null }
          }
          if (text[pos] !== '{') {
            const end = afterValue(text, pos)
            return { end, text: text.slice(pos, end) }
          }
          const next = object(pos, { languageId: null }, d)
          return next.text === '{}' ? { end: next.end, text: null } : next
        }
      },
      depth
    )
  }

  const clearOutputs = { outputs: '[]', execution_count: 'null' }
  function cell(start: number, patch: CellEdit, depth: number): EncodedObject {
    if (patch === 'clear') {
      return object(start, clearOutputs, depth)
    }
    const changes: Members = {}
    for (const key of Object.keys(patch)) {
      const value = patch[key]
      changes[key] = value === undefined ? null : format(value, depth + 1)
    }
    if (patch.cell_type === 'code') {
      changes.metadata = clearLanguage
      changes.outputs = keepOrDefault((token) => token === '[', '[]')
      changes.execution_count = keepOrDefault((token) => /[-0-9]/.test(token), 'null')
    }
    return object(start, changes, depth)
  }

  function array(start: number, depth: number): Value {
    if (text[start] !== '[') {
      return { end: afterValue(text, start), text: null }
    }
    const cells: string[] = []
    let pos = skipSpace(text, start + 1)
    while (text[pos] !== ']') {
      const before = pos
      const patch = edits.get(cells.length)
      if (patch && text[pos] === '{') {
        const item = cell(pos, patch, depth + 1)
        pos = item.end
        cells.push(item.text)
      } else {
        pos = afterValue(text, pos)
        cells.push(text.slice(before, pos))
      }
      pos = nextMember(pos)
    }
    reorder?.(cells, (value) => format(value, depth + 1))
    const space = line(depth + 1)
    return {
      end: pos + 1,
      text: cells.length ? `[${space}${cells.join(`,${space}`)}${line(depth)}]` : '[]'
    }
  }

  const fields: Members = { cells: array }
  if (minor !== undefined) {
    fields.nbformat_minor = String(minor)
  }
  const root = object(begin, fields, 0)
  return text.slice(0, begin) + root.text + text.slice(root.end)
}
