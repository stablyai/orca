import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type React from 'react'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { getUncommittedAreaPathKey } from '../resolve-changes/combined-diff-entries'
import { buildCombinedGitStatusSignature } from '../resolve-changes/combined-diff-git-status-signature'
import { combinedDiffSectionsMatchEntryMetadata } from '../resolve-changes/combined-diff-section-cache-match'
import { isCombinedDiffSectionViewed } from '../browse-files/combined-diff-file-tree-filter'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { clearPendingSectionReloadTimers } from '../load-sections/combined-diff-section-load-registry'
import { buildCombinedDiffSections, extendSnapshotSections } from './build-combined-diff-sections'
import { combinedDiffViewPreferences } from './combined-diff-view-memory'
import { retainCombinedDiffEntryMetadata } from './retain-combined-diff-entry-metadata'
import {
  claimCombinedDiffView,
  markCombinedDiffViewForReload,
  readCombinedDiffViewMemory,
  releaseCombinedDiffView,
  type CombinedDiffViewLease,
  type CombinedDiffViewSuccession
} from './combined-diff-view-cache'
import type { CombinedDiffViewSeed } from './combined-diff-view-seed'

export type CombinedDiffViewRestore = {
  invalidateViewStateCache: () => void
  memoryLeaseRef: React.RefObject<CombinedDiffViewLease | null>
  scrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  scrollOffsetRef: React.RefObject<number>
}

// A file without a status row was committed or reverted. Only an all-changes tab can reopen on newer commits.
function readSectionChangeCheck(
  worktreeId: string,
  isAllMode: boolean
): (section: DiffSection) => boolean {
  const liveStatus = useAppStore.getState().gitStatusByWorktree[worktreeId]
  const changedKeys = liveStatus && new Set(liveStatus.map(getUncommittedAreaPathKey))
  return ({ area, path }) =>
    area === undefined
      ? isAllMode
      : !changedKeys || changedKeys.has(getUncommittedAreaPathKey({ area, path }))
}

/** If the file being read is gone, its place falls to one seen above it, else to the next one, or to the last. */
function moveAnchorToNextSections(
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

export function useCombinedDiffViewRestore({
  entrySet,
  file,
  gitStatusEntries,
  registry,
  setGeneration,
  setSectionHeights,
  setSections,
  succession,
  viewSeed,
  onViewSeedConsumed,
  viewStateKey
}: {
  entrySet: CombinedDiffEntrySet
  file: OpenFile
  gitStatusEntries: GitStatusEntry[]
  registry: CombinedDiffSectionLoadRegistry
  setGeneration: React.Dispatch<React.SetStateAction<number>>
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  /** Set for tab-scoped keys so a reopened tab restores the view its closed predecessor left. */
  succession?: CombinedDiffViewSuccession
  viewSeed: CombinedDiffViewSeed
  /** Resolve rows again after mounting with a previewed or claimed draft. */
  onViewSeedConsumed: () => void
  viewStateKey: string
}): CombinedDiffViewRestore {
  const { worktreeId } = file
  const ownerKey = JSON.stringify([worktreeId, file.filePath, file.runtimeEnvironmentId ?? null])
  const sourceKey = useMemo(
    () =>
      JSON.stringify([
        file.diffSource,
        file.combinedAreaFilter,
        file.branchCompare,
        file.commitCompare
      ]),
    [file.diffSource, file.combinedAreaFilter, file.branchCompare, file.commitCompare]
  )
  const {
    entries,
    entrySignature,
    hasUncommittedEntriesSnapshot,
    isAllMode,
    shouldAutoReloadFromGitStatus,
    treeMode
  } = entrySet
  const {
    generationRef,
    deferredLoadRequestsRef,
    loadSchedulerRef,
    loadedIndicesRef,
    loadingIndicesRef,
    pendingIndexOidReloadsRef,
    reloadTimersRef,
    sectionLoadTokensRef,
    sectionsRef,
    requestSectionReloadRef,
    supersededLoadIndicesRef
  } = registry

  const scrollOffsetRef = useRef(viewSeed.scrollTop)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(viewSeed.scrollAnchor)

  // Create the lease before viewer persist/scroll effects can write.
  const memoryLeaseRef = useRef<CombinedDiffViewLease | null>(null)
  const successionContentKey = succession?.contentKey
  const successionScopeId = succession?.scopeId
  const isSuccessionScopeOpen = succession?.isScopeOpen
  useLayoutEffect(() => {
    const lease = claimCombinedDiffView(
      viewStateKey,
      worktreeId,
      successionContentKey !== undefined && successionScopeId !== undefined && isSuccessionScopeOpen
        ? {
            contentKey: successionContentKey,
            scopeId: successionScopeId,
            isScopeOpen: isSuccessionScopeOpen
          }
        : undefined,
      readSectionChangeCheck(worktreeId, isAllMode)
    )
    memoryLeaseRef.current = lease
    return () => releaseCombinedDiffView(lease)
  }, [
    isAllMode,
    isSuccessionScopeOpen,
    successionContentKey,
    successionScopeId,
    viewStateKey,
    worktreeId
  ])

  // Cache sections and scroll by pane so remount restores them before repaint.
  const initializedEntryStateRef = useRef<{
    viewStateKey: string
    ownerKey: string
    sourceKey: string
    entrySet: CombinedDiffEntrySet
  } | null>(null)
  useLayoutEffect(() => {
    const initializedEntryState = initializedEntryStateRef.current
    const previousView =
      initializedEntryState?.viewStateKey === viewStateKey ? initializedEntryState : null
    const sameSource =
      previousView && previousView.ownerKey === ownerKey && previousView.sourceKey === sourceKey
    // Fresh live arrays can change submodule admission without changing the cache signature.
    if (
      sameSource &&
      previousView.entrySet.entrySignature === entrySignature &&
      previousView.entrySet.hasUncommittedEntriesSnapshot === hasUncommittedEntriesSnapshot &&
      (!shouldAutoReloadFromGitStatus || previousView.entrySet.entries === entries)
    ) {
      return
    }
    initializedEntryStateRef.current = {
      viewStateKey,
      ownerKey,
      sourceKey,
      entrySet
    }
    let requiresFreshSections = previousView !== null && !sameSource
    if (sameSource && previousView.entrySet.hasUncommittedEntriesSnapshot) {
      const expanded = extendSnapshotSections(entrySet, sectionsRef.current)
      if (expanded) {
        sectionsRef.current = expanded
        setSections(expanded)
        return
      }
    }
    if (
      sameSource &&
      previousView.entrySet.shouldAutoReloadFromGitStatus &&
      shouldAutoReloadFromGitStatus
    ) {
      const retained = retainCombinedDiffEntryMetadata({
        entrySet,
        previousEntrySet: previousView.entrySet,
        sections: sectionsRef.current
      })
      if (retained) {
        if (retained.sections !== sectionsRef.current) {
          sectionsRef.current = retained.sections
          setSections(retained.sections)
        }
        for (const index of retained.changedIndices) {
          if (loadedIndicesRef.current.has(index) || loadingIndicesRef.current.has(index)) {
            requestSectionReloadRef.current(index)
          }
        }
        return
      }
      requiresFreshSections = true
    }
    deferredLoadRequestsRef.current.clear()
    const memory = readCombinedDiffViewMemory(viewStateKey)
    if (
      !initializedEntryState &&
      (viewSeed.unsavedEntries.length > 0 || memory?.view?.sections.some(hasUnsavedEdit))
    ) {
      onViewSeedConsumed()
    }
    const cached = requiresFreshSections || memory?.view?.requiresReload ? undefined : memory?.view
    const canRestoreSnapshotSectionsByKey =
      hasUncommittedEntriesSnapshot &&
      cached !== undefined &&
      combinedDiffSectionsMatchEntryMetadata({
        entries,
        sections: cached.sections,
        treeMode
      })
    const canRestoreCachedSections =
      cached &&
      (cached.entrySignature === entrySignature || canRestoreSnapshotSectionsByKey) &&
      (!shouldAutoReloadFromGitStatus ||
        (cached.gitStatusSignature ?? '') ===
          buildCombinedGitStatusSignature(cached.sections, gitStatusEntries)) &&
      (cached.sections.length > 0 || entries.length === 0)
    const expandedCache =
      !initializedEntryState && cached ? extendSnapshotSections(entrySet, cached.sections) : null
    if (cached && (canRestoreCachedSections || expandedCache)) {
      const baseSections = expandedCache ?? cached.sections
      const collapsedPreference = combinedDiffViewPreferences.collapsed
      const restoredSections =
        collapsedPreference === null
          ? baseSections
          : baseSections.map((section) => ({
              ...section,
              collapsed: collapsedPreference
            }))
      sectionsRef.current = restoredSections
      setSections(restoredSections)
      setSectionHeights(cached.sectionHeights)
      loadedIndicesRef.current = new Set(
        cached.loadedIndices.filter((index) => {
          const section = restoredSections[index]
          return section !== undefined && isCombinedDiffSectionViewed(section)
        })
      )
      loadingIndicesRef.current.clear()
      pendingIndexOidReloadsRef.current.clear()
      scrollOffsetRef.current = memory?.scrollTop ?? 0
      scrollAnchorRef.current = memory?.scrollAnchor ?? null
      return
    }

    scrollOffsetRef.current = memory?.scrollTop ?? 0
    scrollAnchorRef.current = memory?.scrollAnchor ?? null
    // A mount takes drafts from the remembered view; a refresh of the same file keeps its own.
    let draftSourceSections: readonly DiffSection[] = []
    if (!previousView) {
      draftSourceSections = memory?.view?.sections ?? []
    } else if (previousView.ownerKey === ownerKey) {
      draftSourceSections = sectionsRef.current
    }
    const nextSections = buildCombinedDiffSections({
      entries,
      previousSections: draftSourceSections,
      restoringView: !initializedEntryState,
      treeMode
    })
    if (scrollAnchorRef.current) {
      moveAnchorToNextSections(scrollAnchorRef.current, draftSourceSections, nextSections)
    }
    setSections(nextSections)
    setSectionHeights({})
    loadedIndicesRef.current.clear()
    loadingIndicesRef.current.clear()
    pendingIndexOidReloadsRef.current.clear()
    sectionLoadTokensRef.current.clear()
    supersededLoadIndicesRef.current.clear()
    clearPendingSectionReloadTimers(reloadTimersRef.current)
    loadSchedulerRef.current.reset()
    generationRef.current += 1
    setGeneration((prev) => prev + 1)
  }, [
    entries,
    entrySet,
    entrySignature,
    generationRef,
    deferredLoadRequestsRef,
    gitStatusEntries,
    hasUncommittedEntriesSnapshot,
    loadSchedulerRef,
    loadedIndicesRef,
    loadingIndicesRef,
    pendingIndexOidReloadsRef,
    reloadTimersRef,
    sectionLoadTokensRef,
    sectionsRef,
    requestSectionReloadRef,
    supersededLoadIndicesRef,
    setGeneration,
    setSectionHeights,
    setSections,
    shouldAutoReloadFromGitStatus,
    treeMode,
    onViewSeedConsumed,
    viewSeed,
    ownerKey,
    sourceKey,
    viewStateKey
  ])

  const invalidateViewStateCache = useCallback((): void => {
    markCombinedDiffViewForReload(memoryLeaseRef.current, sectionsRef.current)
  }, [sectionsRef])

  return {
    invalidateViewStateCache,
    memoryLeaseRef,
    scrollAnchorRef,
    scrollOffsetRef
  }
}
