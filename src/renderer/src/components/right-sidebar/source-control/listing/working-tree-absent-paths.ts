import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'

/**
 * Paths the working tree no longer holds: deleted or renamed away, with nothing recreated there.
 * Rows from other sections (staged, committed) carry their own status and cannot see this.
 */
export function getWorkingTreeAbsentPaths(entries: readonly GitStatusEntry[]): Set<string> {
  const absent = new Set<string>()
  const present = new Set<string>()
  for (const entry of entries) {
    if (entry.status === 'deleted') {
      absent.add(entry.path)
    } else if (entry.area !== 'staged') {
      present.add(entry.path)
    }
    if (entry.status === 'renamed' && entry.oldPath) {
      absent.add(entry.oldPath)
    }
  }
  for (const path of present) {
    absent.delete(path)
  }
  return absent
}
