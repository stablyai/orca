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

/** A diff tab whose right side is the index's or the working file's current state, so a status or disk change must reload it. */
export function isLiveDiffTab(file: Pick<OpenFile, 'diffSource' | 'turnDiff'>): boolean {
  return (
    file.diffSource === 'staged' ||
    file.diffSource === 'unstaged' ||
    (file.diffSource === 'turn' && file.turnDiff?.afterOid === null)
  )
}

/** `fileStatusEntries` are the status rows of this file alone. */
export function shouldReloadDiffOnGitStatusChange(
  file: OpenFile,
  fileStatusEntries?: readonly GitStatusEntry[]
): boolean {
  return (
    file.mode === 'diff' && isLiveDiffTab(file) && hasReloadableStatusEntry(file, fileStatusEntries)
  )
}
