import type { LocalSymbolImport } from './import-path-resolver'

export const NAMED_REEXPORT_PATTERN =
  /^[^\S\r\n]*export(?:\s+type)?\s*\{([^};]{0,2048})\}\s*from\s*['"]([^'"\n]{1,512})['"]/gm
// ECMAScript identifiers are not ASCII-only: `计数`, `café`, and `变量2` are all valid binding names.
export const ES_IDENTIFIER_PATTERN = String.raw`[$_\p{XID_Start}][$\p{XID_Continue}\u200C\u200D]*`
export const ES_ALIAS_PATTERN = new RegExp(
  `^(${ES_IDENTIFIER_PATTERN})\\s+as\\s+(${ES_IDENTIFIER_PATTERN})$`,
  'u'
)
const INLINE_TYPE_MODIFIER_PATTERN = new RegExp(
  `^type\\s(?!\\s*as\\s+${ES_IDENTIFIER_PATTERN}$)\\s*`,
  'u'
)
// Same-length blanking keeps specifier offsets aligned with the cursor.
const SCRIPT_COMMENT_PATTERN = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g
// Covers realistic re-exports (body capped at 2048, specifier at 512); a longer one is missed and falls back.
const MAX_REEXPORT_STATEMENT_CHARS = 4096

/** Strips an inline TypeScript `type` modifier without consuming an identifier literally named `type`. */
export function stripInlineTypeModifier(rawItem: string): string {
  return rawItem.trim().replace(INLINE_TYPE_MODIFIER_PATTERN, '')
}

/** Parses one comment-free `export { ... } from` item: `name`, `type name`, or `source as exported`. */
export function parseNamedReexportItem(
  rawItem: string
): { sourceName: string; exportedName: string } | null {
  const item = stripInlineTypeModifier(rawItem)
  if (!item) {
    return null
  }
  const alias = ES_ALIAS_PATTERN.exec(item)
  return alias
    ? { sourceName: alias[1], exportedName: alias[2] }
    : { sourceName: item, exportedName: item }
}

function toLocalReexportImport(specifier: string, importedName: string): LocalSymbolImport {
  return {
    specifier,
    importedName,
    ...(importedName === 'default' ? { isDefault: true } : {})
  }
}

/** Finds the `export { ... } from` binding of `symbolName` in the statement spanning the 1-based cursor, scanning a bounded window. */
export function findNamedReexportAtCursor(
  sourceText: string,
  lineNumber: number,
  column: number,
  symbolName: string
): LocalSymbolImport | null {
  let lineStart = 0
  for (let line = 1; line < lineNumber; line++) {
    lineStart = sourceText.indexOf('\n', lineStart) + 1
    if (lineStart === 0) {
      return null
    }
  }
  const cursor = lineStart + column - 1
  const searchFrom = Math.max(0, cursor - MAX_REEXPORT_STATEMENT_CHARS)
  if (lineStart < searchFrom) {
    return null
  }
  // Statements begin at a line start, so the window opens at the first one in range.
  const windowStart = searchFrom === 0 ? 0 : sourceText.indexOf('\n', searchFrom - 1) + 1
  const scanText = sourceText.slice(windowStart, cursor + MAX_REEXPORT_STATEMENT_CHARS)
  for (const match of scanText.matchAll(NAMED_REEXPORT_PATTERN)) {
    const start = windowStart + match.index
    if (start > cursor) {
      break
    }
    // Monaco reports the word at its right edge too, so the statement end counts as inside.
    if (cursor <= start + match[0].length) {
      const body = match[1].replace(SCRIPT_COMMENT_PATTERN, (comment) => ' '.repeat(comment.length))
      const cursorInBody = cursor - start - (match[0].indexOf('{') + 1)
      let itemStart = 0
      for (const rawItem of body.split(',')) {
        const itemEnd = itemStart + rawItem.length
        if (cursorInBody >= itemStart && cursorInBody <= itemEnd) {
          const parsed = parseNamedReexportItem(rawItem)
          return parsed && (parsed.exportedName === symbolName || parsed.sourceName === symbolName)
            ? toLocalReexportImport(match[2], parsed.sourceName)
            : null
        }
        itemStart = itemEnd + 1
      }
      return null
    }
  }
  return null
}
