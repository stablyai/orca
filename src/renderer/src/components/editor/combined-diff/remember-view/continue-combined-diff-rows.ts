import type React from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { removeDiffSectionMeasuredHeight } from '../../diff/sections/diff-section-height-cache'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { isCombinedDiffSectionViewed } from '../browse-files/combined-diff-file-tree-filter'
import {
  resetSectionLoadState,
  type CombinedDiffSectionLoadRegistry,
  type SectionLoadState
} from '../load-sections/combined-diff-section-load-registry'
import { holdsDiffReview } from '../load-sections/combined-diff-section-load-state'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { reconcileSnapshotSections } from './build-combined-diff-sections'
import type { CachedCombinedDiffViewState } from './combined-diff-view-cache'
import { combinedDiffViewPreferences } from './combined-diff-view-memory'

/** If the file being read is gone, its place falls to one seen above it, else to the next one, or to the last. */
export function moveAnchorToNextSections(
  anchor: NonNullable<VirtualizedScrollAnchor>,
  previousSections: readonly DiffSection[],
  nextSections: readonly DiffSection[]
): void {
  // Staging gives a file a new key; it is still the same file. A committed row never stands in for it.
  const nextKeys = new Set(nextSections.map((section) => section.key))
  const uncommittedKeys = new Map(
    nextSections.flatMap(({ area, path, key }) => (area === undefined ? [] : [[path, key]]))
  )
  const newKeys = new Map<string, string>()
  for (const { area, key, path } of previousSections) {
    const newKey = uncommittedKeys.get(path)
    if (area !== undefined && newKey !== undefined && !nextKeys.has(key)) {
      newKeys.set(key, newKey)
    }
  }
  const toNextKey = (key: string): string => newKeys.get(key) ?? key

  const previousKeys = previousSections.map((section) => section.key)
  const anchorIndex = previousKeys.indexOf(anchor.key)
  const { fallbackKeys = [], fallbackOffsets = [] } = anchor
  anchor.key = toNextKey(anchor.key)
  if (anchorIndex === -1) {
    anchor.fallbackKeys = fallbackKeys.map(toNextKey)
    return
  }
  const isSeenAbove = (_: unknown, index: number): boolean =>
    index < fallbackOffsets.length && previousKeys.indexOf(fallbackKeys[index]) < anchorIndex
  anchor.fallbackOffsets = fallbackOffsets.filter(isSeenAbove)
  anchor.fallbackKeys = [
    ...fallbackKeys.filter(isSeenAbove),
    ...previousKeys.slice(anchorIndex + 1),
    ...previousKeys.slice(0, anchorIndex).toReversed()
  ].map(toNextKey)
}

export function keepAnchorInList(
  anchor: VirtualizedScrollAnchor,
  previousSections: readonly DiffSection[],
  nextSections: readonly DiffSection[]
): void {
  if (anchor && !nextSections.some((section) => section.key === anchor.key)) {
    moveAnchorToNextSections(anchor, previousSections, nextSections)
  }
}

/** Updates a mounted viewer's rows after a Git change; false when loaded rows would have to move. */
export function updateSnapshotRows({
  anchor,
  entrySet,
  registry,
  setSectionHeights,
  setSections
}: {
  anchor: VirtualizedScrollAnchor
  entrySet: CombinedDiffEntrySet
  registry: SectionLoadState &
    Pick<CombinedDiffSectionLoadRegistry, 'requestSectionReloadRef' | 'sectionsRef'>
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
}): boolean {
  const previousSections = registry.sectionsRef.current
  const next = reconcileSnapshotSections(entrySet, previousSections)
  // An open editor writes to the row index it was mounted with, so a loaded row must not move.
  if (
    !next ||
    next.previousIndices.some(
      (previousIndex, index) =>
        previousIndex !== index && holdsDiffReview(previousSections[previousIndex])
    )
  ) {
    return false
  }
  const resetIndices: number[] = []
  const reloadIndices: number[] = []
  const rowCount = Math.max(previousSections.length, next.sections.length)
  for (let index = 0; index < rowCount; index += 1) {
    const previous = previousSections[index]
    const section = next.sections[index]
    if (next.previousIndices[index] !== index || (section.loadOnDemand && !previous.loadOnDemand)) {
      resetIndices.push(index)
    } else if (section !== previous) {
      reloadIndices.push(index)
    }
  }
  resetSectionLoadState(registry, resetIndices)
  setSectionHeights((heights) =>
    resetIndices.reduce((kept, index) => removeDiffSectionMeasuredHeight(kept, index), heights)
  )
  keepAnchorInList(anchor, previousSections, next.sections)
  registry.sectionsRef.current = next.sections
  setSections(next.sections)
  // These rows keep their key, so they do not mount again and ask for their own load.
  for (const index of reloadIndices) {
    const entry = entrySet.entries[index]
    registry.requestSectionReloadRef.current(
      index,
      'indexOid' in entry ? entry.indexOid : undefined
    )
  }
  return true
}

/** The remembered rows for a mounting viewer, or null when they no longer fit its list. */
export function restoreCachedRows({
  cached,
  canRestoreCachedSections,
  entrySet,
  listSnapshot
}: {
  cached: CachedCombinedDiffViewState
  canRestoreCachedSections: boolean
  entrySet: CombinedDiffEntrySet
  listSnapshot: OpenFile['uncommittedEntriesSnapshot']
}): {
  sections: DiffSection[]
  sectionHeights: Record<number, number>
  loadedIndices: Set<number>
} | null {
  const withCollapsedPreference = (sections: DiffSection[]): DiffSection[] => {
    const { collapsed } = combinedDiffViewPreferences
    return collapsed === null ? sections : sections.map((section) => ({ ...section, collapsed }))
  }
  if (canRestoreCachedSections) {
    const sections = withCollapsedPreference(cached.sections)
    return {
      sections,
      sectionHeights: cached.sectionHeights,
      loadedIndices: new Set(
        cached.loadedIndices.filter(
          (index) => sections[index] !== undefined && isCombinedDiffSectionViewed(sections[index])
        )
      )
    }
  }
  const reconciled =
    listSnapshot && cached.listSnapshot === listSnapshot
      ? reconcileSnapshotSections(entrySet, cached.sections)
      : null
  if (!reconciled) {
    return null
  }
  const sections = withCollapsedPreference(reconciled.sections)
  const cachedLoadedIndices = new Set(cached.loadedIndices)
  const sectionHeights: Record<number, number> = {}
  const loadedIndices = new Set<number>()
  for (const [index, previousIndex] of reconciled.previousIndices.entries()) {
    const height = cached.sectionHeights[previousIndex]
    if (height !== undefined) {
      sectionHeights[index] = height
    }
    if (
      cachedLoadedIndices.has(previousIndex) &&
      reconciled.sections[index] === cached.sections[previousIndex] &&
      isCombinedDiffSectionViewed(sections[index])
    ) {
      loadedIndices.add(index)
    }
  }
  return { sections, sectionHeights, loadedIndices }
}
