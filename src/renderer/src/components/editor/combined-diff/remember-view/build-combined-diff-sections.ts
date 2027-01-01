import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  collectCountedCombinedDiffPasses,
  getCombinedDiffCountingPassKey,
  shouldLoadCombinedDiffOnDemand
} from '../load-sections/combined-diff-on-demand-load'
import {
  getCombinedDiffFileTreeSectionKey,
  type CombinedDiffFileTreeEntry,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'
import { combinedDiffSectionMatchesEntryMetadata } from '../resolve-changes/combined-diff-section-cache-match'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { combinedDiffViewPreferences } from './combined-diff-view-memory'

// Only an exact prefix keeps every row index valid. A loaded section can be the last
// copy of a reviewed diff after a commit. Keep it and the reads still in flight.
export function extendSnapshotSections(
  { entries, treeMode, hasUncommittedEntriesSnapshot }: CombinedDiffEntrySet,
  sections: readonly DiffSection[]
): DiffSection[] | null {
  if (
    !hasUncommittedEntriesSnapshot ||
    treeMode !== 'uncommitted' ||
    !sections.length ||
    entries.length <= sections.length ||
    !sections.every((section, index) =>
      combinedDiffSectionMatchesEntryMetadata(section, entries[index], treeMode)
    )
  ) {
    return null
  }
  return buildCombinedDiffSections({ entries, treeMode, previousSections: [], retained: sections })
}

/** Sections that load from disk again, except `previousSections` with unsaved edits, which have no other copy. */
export function buildCombinedDiffSections({
  entries,
  previousSections,
  restoringView,
  retained,
  treeMode
}: {
  entries: readonly CombinedDiffFileTreeEntry[]
  previousSections: readonly DiffSection[]
  restoringView?: boolean
  retained?: readonly DiffSection[]
  treeMode: CombinedDiffFileTreeMode
}): DiffSection[] {
  const unsavedSections = new Map(
    previousSections.filter(hasUnsavedEdit).map((section) => [section.key, section])
  )
  // Count evidence belongs to each independent pass; all mode must not treat compare success as proof uncommitted rows were counted.
  const countedPasses = collectCountedCombinedDiffPasses(entries)
  const sections = entries.map<DiffSection>((entry, index) => {
    const existing = retained?.[index]
    if (existing) {
      return existing
    }
    const key = getCombinedDiffFileTreeSectionKey(treeMode, entry)
    const metadata = {
      key,
      path: entry.path,
      status: entry.status,
      area: 'area' in entry ? entry.area : undefined,
      oldPath: entry.oldPath,
      added: entry.added,
      removed: entry.removed
    }
    const unsaved = unsavedSections.get(key)
    if (unsaved) {
      unsavedSections.delete(key)
      // Git changed under the edit (a stage, say), so its old side is stale once the edit is gone.
      return { ...unsaved, ...metadata, baselineStale: true }
    }
    const loadOnDemand = shouldLoadCombinedDiffOnDemand({
      added: entry.added,
      removed: entry.removed,
      path: entry.path,
      area: metadata.area,
      submodule: 'submodule' in entry ? entry.submodule : undefined,
      hasCountedSiblings: countedPasses.has(getCombinedDiffCountingPassKey(entry))
    })
    return {
      ...metadata,
      originalContent: '',
      modifiedContent: '',
      collapsed: combinedDiffViewPreferences.collapsed ?? false,
      loading: !loadOnDemand,
      loadOnDemand,
      error: undefined,
      dirty: false,
      diffResult: null,
      largeDiffRenderLimit: null
    }
  })
  // Two splits can preview the same draft and then claim different ones before either paints.
  if (restoringView) {
    for (const draft of unsavedSections.values()) {
      sections.push({ ...draft, baselineStale: true })
    }
  }
  return sections
}
