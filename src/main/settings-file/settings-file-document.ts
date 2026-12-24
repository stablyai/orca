import { isDeepStrictEqual } from 'node:util'
import {
  applyEdits,
  findNodeAtLocation,
  getNodeValue,
  modify,
  parseTree,
  type ParseError
} from 'jsonc-parser'
import type { SettingsFileMistake } from '../../shared/settings/settings-file/settings-file-types'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import type { SettingsFileEntries, SettingsFileRename } from './settings-file-names'

const BYTE_ORDER_MARK = '\uFEFF'

export type ParsedSettingsFile =
  | { ok: true; entries: SettingsFileEntries }
  | { ok: false; mistake: SettingsFileMistake }

/** Comments and trailing commas are allowed. An empty file holds no settings. */
export function parseSettingsFile(raw: string): ParsedSettingsFile {
  const text = withoutByteOrderMark(raw)
  if (text.trim() === '') {
    return { ok: true, entries: new Map() }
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
  const entries = new Map<string, unknown>()
  for (const property of root.children ?? []) {
    const [name, value] = property.children ?? []
    if (!name || !value) {
      continue
    }
    const key = String(getNodeValue(name))
    if (entries.has(key)) {
      // Readers take the last copy and edits change the first, so a write could never settle.
      return { ok: false, mistake: { line: lineAt(name.offset), repeatedKey: key } }
    }
    entries.set(key, getNodeValue(value))
  }
  return { ok: true, entries }
}

/** Renames one entry where it stands, or returns null when the new name is already there. */
function renameEntry(text: string, { from, to, value }: SettingsFileRename): string | null {
  const root = parseTree(text, [], { allowTrailingComma: true })
  const node = root && findNodeAtLocation(root, [from])
  const name = node?.parent?.children?.[0]
  if (!root || !node || !name || findNodeAtLocation(root, [to])) {
    return null
  }
  const edits = [{ offset: name.offset, length: name.length, content: JSON.stringify(to) }]
  if (!isDeepStrictEqual(getNodeValue(node), value)) {
    edits.push({ offset: node.offset, length: node.length, content: JSON.stringify(value) })
  }
  return applyEdits(text, edits)
}

/** Changes only the given entries, keeping comments, order, indentation and line endings. */
export function editSettingsFile(
  raw: string,
  edits: ReadonlyMap<string, unknown>,
  renames: readonly SettingsFileRename[] = []
): string {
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
  const set = (key: string, value: unknown): void => {
    text = applyEdits(text, modify(text, [key], value, { formattingOptions }))
  }
  for (const rename of renames) {
    const renamed = renameEntry(text, rename)
    if (renamed === null) {
      // Left behind, the old line would take effect again if the new one were removed.
      set(rename.from, undefined)
    } else {
      text = renamed
    }
  }
  edits.forEach((value, key) => set(key, value))
  return mark + text
}
