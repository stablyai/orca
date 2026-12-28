import { isRelativeSpecifier } from './import-candidate-paths'

// Starts a statement or follows `;`/`=`, outside comments and strings. Empty group 1 keeps the path in group 3 for both patterns.
const RUBY_REQUIRE_RELATIVE_PATH =
  /(?<=^(?:(?:[^#'"\n]|'[^'\n]*'|"[^"\n]*")*[;=])?\s*)require_relative\s*(?:\(\s*)?()(['"])([^'"\n]{1,512})\2/g
// A path joined further (`'/x.php' . '.dist'`) names another file.
const PHP_REQUIRE_PATH =
  /\b(?:require|include)(?:_once)?\s*(?:\(\s*)?(__DIR__\s*\.\s*)?(['"])([^'"\n]{1,512})\2(?!\s*\.)/gi

/** Extracts a Ruby `require_relative` or PHP `require`/`include` path under the 1-based column as a file-relative specifier. */
export function extractRequirePathAtColumn(
  lineText: string,
  column: number,
  family: 'ruby' | 'php'
): { specifier: string; startColumn: number; endColumn: number } | null {
  const pattern = family === 'ruby' ? RUBY_REQUIRE_RELATIVE_PATH : PHP_REQUIRE_PATH
  const matcher = new RegExp(pattern.source, pattern.flags)
  for (
    let match = matcher.exec(lineText);
    match && match.index < column;
    match = matcher.exec(lineText)
  ) {
    if (
      family === 'php' &&
      (/(?:(?<!-)->|::|\$)$/.test(lineText.slice(0, match.index).trimEnd()) ||
        isPhpCommentOrStringAt(lineText, match.index))
    ) {
      matcher.lastIndex = match.index + 1
      continue
    }
    const raw = match[3]
    const startColumn = match.index + match[0].length - raw.length
    const endColumn = startColumn + raw.length
    if (column < startColumn || column > endColumn) {
      continue
    }
    const specifier = toFileRelativeSpecifier(raw, Boolean(match[1]))
    return specifier ? { specifier, startColumn, endColumn } : null
  }
  return null
}

/** True when `index` sits in a PHP `//`, `#` or `/*` comment or a quoted string; `#[` opens an attribute, not a comment. */
function isPhpCommentOrStringAt(lineText: string, index: number): boolean {
  let quote = ''
  let inBlockComment = false
  // Quotes, `#` and `//` in template HTML before the open tag are not PHP.
  const phpStart = /^.*<\?(?!xml)/i.exec(lineText.slice(0, index))?.[0].length ?? 0
  for (let i = phpStart; i < index; i += 1) {
    const ch = lineText[i]
    const next = lineText[i + 1]
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
    } else if (quote) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = ''
      }
    } else if ((ch === '/' && next === '/') || (ch === '#' && next !== '[')) {
      return true
    } else if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
    } else if (ch === "'" || ch === '"') {
      quote = ch
    }
  }
  return inBlockComment || quote !== ''
}

/** Both resolve from the requiring file's directory. */
function toFileRelativeSpecifier(raw: string, hasDirPrefix: boolean): string | null {
  const path = raw.replace(/\\/g, '/')
  if (path.includes('#{')) {
    return null
  }
  if (path.startsWith('/')) {
    // Only `__DIR__ . '/x.php'` is file-relative; a bare absolute path is outside the worktree.
    return hasDirPrefix ? `.${path}` : null
  }
  return isRelativeSpecifier(path) ? path : `./${path}`
}
