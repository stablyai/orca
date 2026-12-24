import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { splitPathSegments } from '../../../../../../shared/file-access/cross-platform-path'

export function shouldIncludeFileExplorerEntry(entry: DirEntry): boolean {
  return entry.name !== '.git' && entry.name !== 'node_modules'
}

function isDotfileSegment(segment: string): boolean {
  return segment.length > 1 && segment !== '..' && segment.startsWith('.')
}

export function isDotfileRelativePath(relativePath: string, rootPath?: string | null): boolean {
  if (
    !relativePath.startsWith('.') &&
    !relativePath.includes('/.') &&
    !relativePath.includes('\\.')
  ) {
    return false
  }
  return splitPathSegments(relativePath, rootPath).some(isDotfileSegment)
}
