import { hasByteOrderMark } from '../../../../../../shared/text/byte-order-mark'
import { restoreTextAttachments, type ParsedIpynb } from './ipynb-parse'

// Only walk text already validated by JSON.parse. Re-encoding an untouched number can round it.
const PRIMITIVE = /[^,\s}\]]+/y
// Skip runs of string keys and values. Dense escapes fall back to afterString.
const STRING_RUN = /(?:\s*"[^"\\]*(?:\\.[^"\\]*){0,8}"\s*[:,]?){1,128}/y
const STRUCTURE = /["{}[\]]/g
// Bound backtracking storage even for a stream with millions of escaped quotes.
const STRING_CHUNK = /[^"\\]*(?:\\.[^"\\]*){0,256}/y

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
  if (text[start + 1] === '}' || text[start + 1] === ']') {
    return start + 2
  }
  let depth = 1
  STRUCTURE.lastIndex = start + 1
  while (STRUCTURE.test(text)) {
    const token = text[STRUCTURE.lastIndex - 1]
    if (token === '"') {
      STRING_RUN.lastIndex = STRUCTURE.lastIndex - 1
      STRUCTURE.lastIndex = STRING_RUN.test(text)
        ? STRING_RUN.lastIndex
        : afterString(text, STRUCTURE.lastIndex - 1)
    } else if (token === '[' || token === '{') {
      depth++
    } else if (--depth === 0) {
      return STRUCTURE.lastIndex
    }
  }
  throw new Error('Unterminated notebook value')
}

type Value = { end: number; text: string | null }
type MemberEdit = Value & { keyIndex: number; previousEnd: number; valueStart: number }
type EncodedObject = { end: number; text: string }
type Change = string | null | ((start: number, depth: number) => Value)
type Members = Record<string, Change>
type CellEdit = Record<string, unknown> | 'clear'
export type CellEdits = (CellEdit | undefined)[]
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

  function member(pos: number) {
    const keyEnd = afterString(text, pos)
    const rawKey = text.slice(pos + 1, keyEnd - 1)
    const key: string = rawKey.includes('\\') ? JSON.parse(text.slice(pos, keyEnd)) : rawKey
    const valueStart = skipSpace(text, skipSpace(text, keyEnd) + 1)
    return { key, valueStart }
  }

  function attachmentJson(start: number) {
    let raw
    let pos = skipSpace(text, start + 1)
    while (text[pos] !== '}') {
      const { key, valueStart } = member(pos)
      const end = afterValue(text, valueStart)
      if (key === 'attachments') {
        raw = text.slice(valueStart, end)
      }
      pos = nextMember(end)
    }
    return raw
  }

  function object(start: number, patch: Members, depth: number): EncodedObject {
    const keys = Object.keys(patch)
    const lastEdit: number[] = []
    const changes: MemberEdit[] = []
    let end = start + 1
    let pos = skipSpace(text, end)
    while (text[pos] !== '}') {
      const { key, valueStart } = member(pos)
      const index = keys.indexOf(key)
      if (index !== -1) {
        const change = patch[keys[index]]
        const updated =
          typeof change === 'function'
            ? change(valueStart, depth + 1)
            : { end: afterValue(text, valueStart), text: change }
        // JSON.parse uses the last occurrence of a duplicate key.
        lastEdit[index] = changes.length
        changes.push({
          keyIndex: index,
          previousEnd: end,
          valueStart,
          end: updated.end,
          text: updated.text
        })
        end = updated.end
      } else {
        end = afterValue(text, valueStart)
      }
      pos = nextMember(end)
    }
    let cursor = start + 1
    let body = ''
    for (let i = 0; i < changes.length; i++) {
      const changed = changes[i]
      if (changed.text !== null && lastEdit[changed.keyIndex] === i) {
        body += text.slice(cursor, changed.valueStart) + changed.text
        cursor = changed.end
      } else if (!body && changed.previousEnd <= cursor) {
        // When removing the first field, drop its following comma instead.
        const comma = skipSpace(text, changed.end)
        cursor = text[comma] === ',' ? comma + 1 : changed.end
      } else {
        body += text.slice(cursor, changed.previousEnd)
        cursor = changed.end
      }
    }
    body += text.slice(cursor, end)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const change = patch[key]
      if (lastEdit[i] !== undefined || change === null) {
        continue
      }
      const updated = typeof change === 'function' ? change(-1, depth + 1).text : change
      if (updated !== null) {
        body += `${body ? ',' : ''}${line(depth + 1)}${JSON.stringify(key)}: ${updated}`
      }
    }
    return { end: pos + 1, text: body ? `{${body}${text.slice(end, pos + 1)}` : '{}' }
  }

  function keepOrDefault(test: (token: string) => boolean, fallback: string): Change {
    return (start) => {
      const end = start < 0 ? 0 : afterValue(text, start)
      return { end, text: start >= 0 && test(text[start]) ? text.slice(start, end) : fallback }
    }
  }

  function codeMetadata(start: number, depth: number, stored: Record<string, string>): Value {
    if (text[start] !== '{') {
      const body = Object.entries(stored)
        .map(([key, value]) => `${JSON.stringify(key)}:${value}`)
        .join(',')
      return { end: start < 0 ? 0 : afterValue(text, start), text: `{${body}}` }
    }
    return object(
      start,
      {
        ...stored,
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
  function cell(start: number, patch: CellEdit, depth: number, index: number): EncodedObject {
    if (patch === 'clear') {
      return object(start, clearOutputs, depth)
    }
    const changes: Members = {}
    for (const key of Object.keys(patch)) {
      const value = patch[key]
      changes[key] = value === undefined ? null : format(value, depth + 1)
    }
    const storage = patch.cell_type
      ? notebook.cells[notebook.visibleIndices.indexOf(index)]?.textAttachmentStorage
      : undefined
    if (patch.cell_type === 'code') {
      const stored: Record<string, string> = {}
      if (storage && 'write' in storage) {
        if (storage.guard) {
          stored[storage.write] = JSON.stringify(storage.guard)
        } else {
          const json = attachmentJson(start)
          if (json !== undefined) {
            stored[storage.write] = JSON.stringify(
              storage.raw ? { version: 1, rawJson: json } : { version: 1, json }
            )
            changes.attachments = null
          }
        }
      }
      changes.metadata = (pos, d) => codeMetadata(pos, d, stored)
      changes.outputs = keepOrDefault((token) => token === '[', '[]')
      changes.execution_count = keepOrDefault((token) => /[-0-9]/.test(token), 'null')
    } else if (storage && 'restore' in storage) {
      const restore = restoreTextAttachments(storage.restore)
      if (restore) {
        changes.attachments = restore.json ?? null
        const value = restore.guard ? JSON.stringify(restore.guard) : null
        changes.metadata = (pos, d) =>
          text[pos] === '{'
            ? object(pos, { [restore.key]: value }, d)
            : { end: pos < 0 ? 0 : afterValue(text, pos), text: null }
      }
    }
    return object(start, changes, depth)
  }

  function array(start: number, depth: number): Value {
    if (text[start] !== '[') {
      return { end: afterValue(text, start), text: null }
    }
    const cells: string[] = []
    let pos = skipSpace(text, start + 1)
    let cursor = start
    let index = 0
    while (text[pos] !== ']') {
      const before = pos
      const patch = edits[index]
      const item = patch && text[pos] === '{' ? cell(pos, patch, depth + 1, index) : null
      index++
      pos = item?.end ?? afterValue(text, pos)
      if (reorder) {
        cells.push(item?.text ?? text.slice(before, pos))
      } else if (item) {
        cells.push(text.slice(cursor, before), item.text)
        cursor = pos
      }
      pos = nextMember(pos)
    }
    if (!reorder) {
      cells.push(text.slice(cursor, pos + 1))
      return { end: pos + 1, text: cells.join('') }
    }
    reorder(cells, (value) => format(value, depth + 1))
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
