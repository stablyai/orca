import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'
import { splitPathSegments } from '../../../../../../shared/file-access/cross-platform-path'

// Git never reports .git as ignored, so no setting could hide it later.
export function shouldIncludeFileExplorerEntry(entry: DirEntry): boolean {
  return entry.name !== '.git'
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
