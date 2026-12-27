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
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { combinedDiffViewPreferences } from './combined-diff-view-memory'

/** Sections that load from disk again, except `previousSections` with unsaved edits, which have no other copy. */
export function buildCombinedDiffSections({
  entries,
  previousSections,
  restoringView,
  treeMode
}: {
  entries: readonly CombinedDiffFileTreeEntry[]
  previousSections: readonly DiffSection[]
  restoringView?: boolean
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
