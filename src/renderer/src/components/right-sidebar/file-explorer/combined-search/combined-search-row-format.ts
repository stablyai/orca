import type { SearchFileResult } from '../../../../../../shared/file-search/code-search-types'

const fileMaxLineDigitsCache = new WeakMap<SearchFileResult, number>()

export function formatScopeHeadingPath(scopePath: string): string {
  const segments = scopePath.split(/[\\/]+/).filter(Boolean)
  if (segments.length <= 2) {
    return scopePath
  }
  const sep = scopePath.includes('\\') && !scopePath.includes('/') ? '\\' : '/'
  return `…${sep}${segments.slice(-2).join(sep)}`
}

export function getFileLineNumberDigits(fileResult: SearchFileResult): number {
  const cached = fileMaxLineDigitsCache.get(fileResult)
  if (cached !== undefined) {
    return cached
  }
  let maxLine = 0
  for (const match of fileResult.matches) {
    if (match.line > maxLine) {
      maxLine = match.line
    }
  }
  const digits = Math.max(1, String(maxLine).length)
  fileMaxLineDigitsCache.set(fileResult, digits)
  return digits
}
