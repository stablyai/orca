import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import { createFileNameFilterMatcher } from '../../../../shared/file-listing/file-name-filter-tokens'
import { normalizeQuickOpenRgLine } from '../../../../shared/quick-open/quick-open-filter'
import { getQuickOpenRgOutputMode } from '../../../../shared/quick-open/quick-open-ripgrep-output-mode'

export function createListingNameMatcher(tokens: readonly string[] | undefined) {
  if (!tokens?.length) {
    return undefined
  }
  const matcher = createFileNameFilterMatcher(tokens)
  return {
    usesUnicode: matcher.usesUnicode,
    matches(path: string, chunkIsLowercase: boolean, chunkIsComposed: boolean): boolean {
      const lowerPath = chunkIsLowercase ? path : path.toLowerCase()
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

export function readListingFilenameChunk(
  buffer: string,
  checkUnicode: boolean,
  visit: (rawLine: string, chunkIsLowercase: boolean, chunkIsComposed: boolean) => boolean
): string | null {
  let start = 0
  let delimiter = buffer.indexOf('\0')
  if (delimiter === -1) {
    return buffer
  }
  // A composed chunk proves every NUL-delimited name in it is composed, without normalizing per file.
  const loweredChunk = checkUnicode ? buffer.toLowerCase() : ''
  const isLowercase = loweredChunk === buffer
  const isComposed = loweredChunk !== '' && loweredChunk.normalize('NFC') === loweredChunk
  while (delimiter !== -1) {
    if (visit(buffer.substring(start, delimiter), isLowercase, isComposed)) {
      return null
    }
    start = delimiter + 1
    delimiter = buffer.indexOf('\0', start)
  }
  return start < buffer.length ? buffer.substring(start) : ''
}
