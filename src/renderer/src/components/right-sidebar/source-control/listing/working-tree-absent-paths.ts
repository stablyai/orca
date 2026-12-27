import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'

/**
 * Paths Git reports missing from the working tree: a working-tree delete (index has the file, disk
 * does not). Rows from other sections (staged, committed) carry their own status and cannot see this.
 * A staged delete or a renamed-away path is not counted: an ignored file kept on disk after
 * `git rm --cached` gives the same status as a removed one.
 */
export function getWorkingTreeAbsentPaths(entries: readonly GitStatusEntry[]): Set<string> {
  const absent = new Set<string>()
  for (const entry of entries) {
    if (entry.status === 'deleted' && entry.area === 'unstaged') {
      absent.add(entry.path)
    }
  }
  return absent
}
