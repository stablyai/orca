import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  collectCountedCombinedDiffPasses,
  getCombinedDiffCountingPassKey,
  shouldLoadCombinedDiffOnDemand
} from '../load-sections/combined-diff-on-demand-load'
import {
  createCombinedDiffSectionIndexMap,
  getCombinedDiffFileTreeSectionKey,
  type CombinedDiffFileTreeEntry,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'
import { combinedDiffSectionMatchesEntryMetadata } from '../resolve-changes/combined-diff-section-cache-match'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { combinedDiffViewPreferences } from './combined-diff-view-memory'

/** The list after a Git change. A row in the same place keeps its loaded section, which can be the
 *  last copy of a reviewed diff after a commit; a new object there means its metadata changed. */
export function reconcileSnapshotSections(
  { entries, treeMode, hasUncommittedEntriesSnapshot }: CombinedDiffEntrySet,
  previousSections: readonly DiffSection[]
): { sections: DiffSection[]; previousIndices: number[] } | null {
  if (!hasUncommittedEntriesSnapshot || treeMode !== 'uncommitted' || !previousSections.length) {
    return null
  }
  const indexByKey = createCombinedDiffSectionIndexMap(previousSections)
  const retained = new Map<string, DiffSection>()
  for (const [entryIndex, entry] of entries.entries()) {
    const index = indexByKey.get(getCombinedDiffFileTreeSectionKey(treeMode, entry))
    const section = index === undefined ? undefined : previousSections[index]
    if (
      section &&
      !hasUnsavedEdit(section) &&
      (index === entryIndex || combinedDiffSectionMatchesEntryMetadata(section, entry, treeMode))
    ) {
      retained.set(section.key, section)
    }
  }
  const collapsedByPath = new Map(previousSections.map(({ path, collapsed }) => [path, collapsed]))
  const isKept = (section: DiffSection): boolean =>
    retained.has(section.key) || hasUnsavedEdit(section)
  const sections = buildCombinedDiffSections({
    entries,
    previousSections,
    retained,
    treeMode
  }).map((section) =>
    isKept(section)
      ? section
      : { ...section, collapsed: collapsedByPath.get(section.path) ?? section.collapsed }
  )
  return {
    sections,
    previousIndices: sections.map((section) =>
      isKept(section) ? (indexByKey.get(section.key) ?? -1) : -1
    )
  }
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
  retained?: ReadonlyMap<string, DiffSection>
  treeMode: CombinedDiffFileTreeMode
}): DiffSection[] {
  const unsavedSections = new Map(
    previousSections.filter(hasUnsavedEdit).map((section) => [section.key, section])
  )
  // Count evidence belongs to each independent pass; all mode must not treat compare success as proof uncommitted rows were counted.
  const countedPasses = collectCountedCombinedDiffPasses(entries)
  const sections = entries.map<DiffSection>((entry) => {
    const key = getCombinedDiffFileTreeSectionKey(treeMode, entry)
    const metadata = {
      key,
      path: entry.path,
      status: entry.status,
      area: 'area' in entry ? entry.area : undefined,
      oldPath: entry.oldPath,
      executableBitChange: entry.executableBitChange,
      added: entry.added,
      removed: entry.removed
    }
    const unsaved = unsavedSections.get(key)
    if (unsaved) {
      unsavedSections.delete(key)
      if (retained && combinedDiffSectionMatchesEntryMetadata(unsaved, entry, treeMode)) {
        return unsaved
      }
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
    const existing = retained?.get(key)
    if (existing) {
      const loadsByItselfNow = existing.loadOnDemand === true && !loadOnDemand
      if (!loadsByItselfNow && combinedDiffSectionMatchesEntryMetadata(existing, entry, treeMode)) {
        return existing
      }
      return {
        ...existing,
        ...metadata,
        ...(existing.diffResult
          ? { unreadSinceReopen: true }
          : { loadOnDemand, loading: !loadOnDemand })
      }
    }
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
