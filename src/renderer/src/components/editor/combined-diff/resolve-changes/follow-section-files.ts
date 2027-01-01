import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { getRetainedResolvedSnapshotEntries } from './combined-diff-git-status-signature'

/** A row the tab already lists, and whether removing it would lose a loaded diff or typed text. */
export type ListedSnapshotRow = {
  entry: GitStatusEntry
  holdsReview: boolean
  isUnsaved: boolean
}

export function getListedSnapshotRows(
  sections: readonly DiffSection[],
  holdsReview: (section: DiffSection) => boolean
): ListedSnapshotRow[] {
  return sections.flatMap((section) =>
    getRetainedResolvedSnapshotEntries([section]).map((entry) => ({
      entry,
      holdsReview: holdsReview(section),
      isUnsaved: hasUnsavedEdit(section)
    }))
  )
}

/** True when a new list replaces one that gained files, even if both now name the same rows. */
export function replacesFollowedList(
  previousSnapshot: readonly GitStatusEntry[] | undefined,
  nextSnapshot: readonly GitStatusEntry[] | undefined,
  previousSections: readonly DiffSection[]
): boolean {
  if (!previousSnapshot || previousSnapshot === nextSnapshot) {
    return false
  }
  const openedPaths = new Set(
    previousSnapshot.flatMap(({ conflictStatus, path }) =>
      conflictStatus === 'unresolved' ? [] : [path]
    )
  )
  // Committed rows have no area and never come from the snapshot.
  return previousSections.some(({ area, path }) => area !== undefined && !openedPaths.has(path))
}

/** Adds files that appeared in the tab's Source Control section after it was opened. Files it was
 *  opened with always stay; an added one leaves with its Git status unless it was loaded. */
export function followSectionFiles(
  snapshotEntries: GitStatusEntry[],
  {
    areaFilter,
    liveEntries,
    listedRows,
    isOwnStatus,
    isStatusComplete,
    isMounted
  }: {
    areaFilter: OpenFile['combinedAreaFilter']
    liveEntries: readonly GitStatusEntry[]
    listedRows: readonly ListedSnapshotRow[]
    /** False when the status was read on another host than the tab's. */
    isOwnStatus: boolean
    isStatusComplete: boolean
    isMounted: boolean
  }
): GitStatusEntry[] {
  if (
    (areaFilter !== 'unstaged' && areaFilter !== 'staged') ||
    snapshotEntries.length === 0 ||
    snapshotEntries.some((entry) => entry.conflictStatus)
  ) {
    return snapshotEntries
  }
  const snapshotPaths = new Set(snapshotEntries.map((entry) => entry.path))
  const livePaths = new Set(liveEntries.map((entry) => entry.path))
  const pendingByPath = new Map<string, GitStatusEntry>()
  for (const entry of isOwnStatus ? liveEntries : []) {
    // The Changes section also lists untracked files. Conflicts have their own section.
    const isInSection =
      entry.area === areaFilter || (areaFilter === 'unstaged' && entry.area === 'untracked')
    if (isInSection && !entry.conflictStatus && !snapshotPaths.has(entry.path)) {
      pendingByPath.set(entry.path, entry)
    }
  }

  const addedRows = listedRows.filter(({ entry }) => !snapshotPaths.has(entry.path))
  // Open editors are bound to their row index, so nothing above a loaded row leaves while mounted.
  const lastFixedIndex = isMounted ? addedRows.findLastIndex((row) => row.holdsReview) : -1
  const keptEntries = addedRows
    .filter(
      ({ entry, holdsReview }, index) =>
        holdsReview ||
        index < lastFixedIndex ||
        !isOwnStatus ||
        !isStatusComplete ||
        livePaths.has(entry.path)
    )
    .map(({ entry, isUnsaved }) => {
      const live = pendingByPath.get(entry.path)
      pendingByPath.delete(entry.path)
      if (!live || isUnsaved) {
        return entry
      }
      // A row keeps its counts until Git compares it differently, as when an added file becomes a rename.
      const isSameChange =
        live.area === entry.area && live.status === entry.status && live.oldPath === entry.oldPath
      return isSameChange ? { ...live, ...entry } : live
    })
  return [...snapshotEntries, ...keptEntries, ...pendingByPath.values()]
}
