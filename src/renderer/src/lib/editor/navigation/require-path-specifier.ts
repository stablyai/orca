import { isRelativeSpecifier } from './import-candidate-paths'

// Group 1 is unused for Ruby; it keeps the path in group 3 for both patterns.
const RUBY_REQUIRE_RELATIVE_LINE = /^\s*require_relative\s*\(?\s*()(['"])([^'"\n]{1,512})\2/g
const PHP_REQUIRE_PATH =
  /\b(?:require|include)(?:_once)?\s*\(?\s*(__DIR__\s*\.\s*)?(['"])([^'"\n]{1,512})\2/g

/** Extracts a Ruby `require_relative` or PHP `require`/`include` path under the 1-based column as a file-relative specifier. */
export function extractRequirePathAtColumn(
  lineText: string,
  column: number,
  family: 'ruby' | 'php'
): { specifier: string; startColumn: number; endColumn: number } | null {
  const pattern = family === 'ruby' ? RUBY_REQUIRE_RELATIVE_LINE : PHP_REQUIRE_PATH
  for (const match of lineText.matchAll(pattern)) {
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
