import { isRelativeSpecifier } from './import-candidate-paths'

// Starts a statement or follows `;`/`=`, outside comments and strings. Empty group 1 keeps the path in group 3 for both patterns.
const RUBY_REQUIRE_RELATIVE_PATH =
  /(?<=^(?:(?:[^#'"\n]|'[^'\n]*'|"[^"\n]*")*[;=])?\s*)require_relative\s*(?:\(\s*)?()(['"])([^'"\n]{1,512})\2/g
// A path joined further (`'/x.php' . '.dist'`) names another file.
const PHP_REQUIRE_PATH =
  /\b(?:require|include)(?:_once)?\s*(?:\(\s*)?(__DIR__\s*\.\s*)?(['"])([^'"\n]{1,512})\2(?!\s*\.)/g

/** Extracts a Ruby `require_relative` or PHP `require`/`include` path under the 1-based column as a file-relative specifier. */
export function extractRequirePathAtColumn(
  lineText: string,
  column: number,
  family: 'ruby' | 'php'
): { specifier: string; startColumn: number; endColumn: number } | null {
  const pattern = family === 'ruby' ? RUBY_REQUIRE_RELATIVE_PATH : PHP_REQUIRE_PATH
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
