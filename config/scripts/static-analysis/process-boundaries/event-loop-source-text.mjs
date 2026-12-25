import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'

const ESCAPE =
  /\\(?:u\{([\da-fA-F]{1,6})\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([0-7]{1,3})|(\r\n|[^]))/g
const PATH_LITERAL = /(['"`])(?=((?:\.|#shared[\\/]|@renderer[\\/]|@[\\/]|src[\\/])[^'"`\n]*)\1)/g
const SQLITE_LITERAL =
  /(['"`])(?=(?:node:sqlite|better-sqlite3|(?:[^'"`\n]*\/)?(?:sync-database|sqlite-statement)(?:\.[cm]?[jt]s)?)\1)/
const STAR_EXPORT = /\bexport(?:\s|\/\*[^]*?\*\/|\/\/.*\n)*\*/

/** Source text with escapes decoded: an identifier or string literal then always appears by its real name. */
function decodeEscapes(contents) {
  if (!contents.includes('\\')) {
    return contents
  }
  return contents.replace(ESCAPE, (_, braced, unicode, hex, octal, other) => {
    const code = braced ?? unicode ?? hex
    if (code !== undefined || octal !== undefined) {
      const point = code === undefined ? Number.parseInt(octal, 8) : Number.parseInt(code, 16)
      return point <= 0x10ffff ? String.fromCodePoint(point) : ' '
    }
    return /[\r\n\u2028\u2029]/.test(other) ? '' : 'bfnrtv'.includes(other) ? ' ' : other
  })
}

/**
 * What a file could possibly load or name, from its text alone. Every specifier a parser would find is a quoted
 * literal here, so a file these facts rule out needs no AST; one they do not rule out still gets the exact analysis.
 */
export function describeSourceText(file, contents) {
  const text = decodeEscapes(contents)
  const modules = new Set()
  for (const [, , literal] of text.matchAll(PATH_LITERAL)) {
    const specifier = literal.replaceAll('\\', '/')
    modules.add((sourceImportPath(file, specifier) ?? specifier).replace(/\.[cm]?[jt]sx?$/, ''))
  }
  return {
    text,
    modules: [...modules],
    exportsStar: STAR_EXPORT.test(text),
    mayCallSqlite:
      file.endsWith('/sqlite/sync-database.ts') ||
      SQLITE_LITERAL.test(text) ||
      (/\bdb\b/.test(text) && /\b(?:prepare|exec|pragma|transaction)\b/.test(text))
  }
}

/** Whether a file that loads a module could bind or re-export one of `names`; default and star forms omit the name. */
export function couldNameExport(sourceText, names) {
  return (
    sourceText.exportsStar ||
    names.some((name) => name === 'default' || sourceText.text.includes(name))
  )
}
