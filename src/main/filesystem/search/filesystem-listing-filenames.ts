import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  createFileNameFilterMatcher,
  foldFinalSigma
} from '../../../shared/file-listing/file-name-filter-tokens'
import { normalizeQuickOpenRgLine } from '../../../shared/quick-open/quick-open-filter'
import { getQuickOpenRgOutputMode } from '../../../shared/quick-open/quick-open-ripgrep-output-mode'

export function createListingNameMatcher(tokens: readonly string[] | undefined) {
  if (!tokens?.length) {
    return undefined
  }
  const matcher = createFileNameFilterMatcher(tokens)
  return {
    usesUnicode: matcher.usesUnicode,
    matches(path: string, chunkIsLowercase: boolean, chunkIsComposed: boolean): boolean {
      const lower = chunkIsLowercase ? path : path.toLowerCase()
      // ASCII tokens never contain sigma, so their listings skip the fold.
      const lowerPath = matcher.usesUnicode ? foldFinalSigma(lower) : lower
      return matcher.matches(lowerPath, chunkIsComposed ? lowerPath : undefined)
    }
  }
}

export function resolveListingRelativePath(
  rawLine: string,
  rootPath: string,
  wslDistro?: string
): string | null {
  const translated =
    wslDistro && rawLine.startsWith('/') ? toWindowsWslPath(rawLine, wslDistro) : rawLine
  return normalizeQuickOpenRgLine(
    translated,
    getQuickOpenRgOutputMode(rawLine, translated, rootPath)
  )
}

/** Visits each NUL-terminated name in `names`; returns true when `visit` asks to stop. */
export function readListingFilenameChunk(
  names: string,
  checkUnicode: boolean,
  visit: (rawLine: string, chunkIsLowercase: boolean, chunkIsComposed: boolean) => boolean
): boolean {
  let start = 0
  let delimiter = names.indexOf('\0')
  if (delimiter === -1) {
    return false
  }
  // A composed chunk proves every NUL-delimited name in it is composed, without normalizing per file.
  const loweredChunk = checkUnicode ? names.toLowerCase() : ''
  const isLowercase = loweredChunk === names
  const isComposed = loweredChunk !== '' && loweredChunk.normalize('NFC') === loweredChunk
  while (delimiter !== -1) {
    if (visit(names.slice(start, delimiter), isLowercase, isComposed)) {
      return true
    }
    start = delimiter + 1
    delimiter = names.indexOf('\0', start)
  }
  return false
}
