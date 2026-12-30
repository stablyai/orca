import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import {
  createFileNameFilterMatcher,
  lowerFileNameFilterText
} from '#shared/file-listing/file-name-filter-tokens'
import { normalizeQuickOpenRgLine } from '#shared/quick-open/quick-open-filter'
import { getQuickOpenRgOutputMode } from '#shared/quick-open/quick-open-ripgrep-output-mode'

export function createListingNameMatcher(tokens: readonly string[] | undefined) {
  if (!tokens?.length) {
    return undefined
  }
  const matcher = createFileNameFilterMatcher(tokens)
  const matchKind = (
    path: string,
    chunkIsLowercase: boolean,
    chunkIsComposed: boolean,
    allowInitials = true
  ) => {
    const lowerPath = chunkIsLowercase ? path : lowerFileNameFilterText(path)
    return matcher.matchKind(
      lowerPath,
      chunkIsComposed ? lowerPath : undefined,
      allowInitials ? path : undefined
    )
  }
  return {
    usesUnicode: matcher.usesUnicode,
    matchKind,
    matches: (path: string, chunkIsLowercase: boolean, chunkIsComposed: boolean) =>
      matchKind(path, chunkIsLowercase, chunkIsComposed) !== false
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
  const loweredChunk = checkUnicode ? lowerFileNameFilterText(names) : ''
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
