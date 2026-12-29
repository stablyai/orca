import type { DirEntry } from '../../../../../../shared/file-listing/directory-entry'

// Git never reports .git as ignored, so no setting could hide it later.
export function shouldIncludeFileExplorerEntry(entry: DirEntry): boolean {
  return entry.name !== '.git'
}
