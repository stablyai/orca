import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitStatusEntry } from '../../../../../shared/git/status/git-status-types'

export function isReloadableSingleFileDiffTab(file: OpenFile): boolean {
  return (
    file.mode === 'diff' &&
    file.diffSource !== undefined &&
    file.diffSource !== 'combined-all' &&
    file.diffSource !== 'combined-uncommitted' &&
    file.diffSource !== 'combined-branch' &&
    file.diffSource !== 'combined-commit'
  )
}

function hasReloadableStatusEntry(
  file: OpenFile,
  fileStatusEntries: readonly GitStatusEntry[] | undefined
): boolean {
  if (fileStatusEntries === undefined) {
    return true
  }

  // Diff tabs capture one status area; staging/commit moves must not silently replace their review context.
  if (file.diffSource === 'unstaged') {
    return fileStatusEntries.some(
      (entry) => entry.area === 'unstaged' || entry.area === 'untracked'
    )
  }

  if (file.diffSource === 'staged') {
    return fileStatusEntries.some((entry) => entry.area === 'staged')
  }

  return true
}

/** `fileStatusEntries` are the status rows of this file alone. */
export function shouldReloadDiffOnGitStatusChange(
  file: OpenFile,
  fileStatusEntries?: readonly GitStatusEntry[]
): boolean {
  return (
    file.mode === 'diff' &&
    // Why: a turn still open to the working tree shows that file as it is now.
    (file.diffSource === 'unstaged' ||
      file.diffSource === 'staged' ||
      (file.diffSource === 'turn' && file.turnDiff?.afterOid === null)) &&
    hasReloadableStatusEntry(file, fileStatusEntries)
  )
}
