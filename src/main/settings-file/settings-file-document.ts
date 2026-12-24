import { applyEdits, getNodeValue, modify, parseTree, type ParseError } from 'jsonc-parser'
import type { SettingsFileMistake } from '../../shared/settings/settings-file/settings-file-types'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'

const BYTE_ORDER_MARK = '\uFEFF'

export type ParsedSettingsFile =
  | { ok: true; values: ReadonlyMap<string, unknown> }
  | { ok: false; mistake: SettingsFileMistake }

/** Comments and trailing commas are allowed. An empty file holds no settings. */
export function parseSettingsFile(raw: string): ParsedSettingsFile {
  const text = withoutByteOrderMark(raw)
  if (text.trim() === '') {
    return { ok: true, values: new Map() }
  }
  const lineAt = (offset: number): number => text.slice(0, offset).split('\n').length
  const errors: ParseError[] = []
  const root = parseTree(text, errors, { allowTrailingComma: true })
  const [first] = errors
  if (first) {
    return { ok: false, mistake: { line: lineAt(first.offset) } }
  }
  if (root?.type !== 'object') {
    return { ok: false, mistake: { line: lineAt(root?.offset ?? 0) } }
  }
  const values = new Map<string, unknown>()
  for (const property of root.children ?? []) {
    const [name, value] = property.children ?? []
    if (!name || !value) {
      continue
    }
    const key = String(getNodeValue(name))
    if (values.has(key)) {
      // Readers take the last copy and edits change the first, so a write could never settle.
      return { ok: false, mistake: { line: lineAt(name.offset), repeatedKey: key } }
    }
    values.set(key, getNodeValue(value))
  }
  return { ok: true, values }
}

/** Changes only the given keys, keeping comments, order, indentation and line endings. */
export function editSettingsFile(raw: string, edits: ReadonlyMap<string, unknown>): string {
  const mark = raw.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : ''
  let text = withoutByteOrderMark(raw)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const indent = /^([ \t]+)["/]/m.exec(text)?.[1] ?? '  '
  if (text.trim() === '') {
    text = `{}${eol}`
  }
  const formattingOptions = {
    eol,
    insertSpaces: !indent.includes('\t'),
    tabSize: indent.includes('\t') ? 1 : indent.length
  }
  for (const [key, value] of edits) {
    text = applyEdits(text, modify(text, [key], value, { formattingOptions }))
  }
  return mark + text
}
