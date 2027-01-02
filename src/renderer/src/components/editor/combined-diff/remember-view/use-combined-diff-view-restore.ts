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
import { replacesFollowedList } from '../resolve-changes/follow-section-files'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { clearPendingSectionReloadTimers } from '../load-sections/combined-diff-section-load-registry'
import { buildCombinedDiffSections } from './build-combined-diff-sections'
import {
  keepAnchorInList,
  moveAnchorToNextSections,
  restoreCachedRows,
  updateSnapshotRows
} from './continue-combined-diff-rows'
import { retainCombinedDiffEntryMetadata } from './retain-combined-diff-entry-metadata'
import {
  claimCombinedDiffView,
  markCombinedDiffSectionUnread,
  readCombinedDiffViewMemory,
  releaseCombinedDiffView,
  type CombinedDiffViewLease,
  type CombinedDiffViewSuccession
} from './combined-diff-view-cache'
import type { CombinedDiffViewSeed } from './combined-diff-view-seed'

export type CombinedDiffViewRestore = {
  invalidateViewStateCache: (index: number) => void
  memoryLeaseRef: React.RefObject<CombinedDiffViewLease | null>
  scrollAnchorRef: React.RefObject<VirtualizedScrollAnchor>
  scrollOffsetRef: React.RefObject<number>
}

type InitializedEntryState = {
  viewStateKey: string
  ownerKey: string
  sourceKey: string
  entrySet: CombinedDiffEntrySet
  listSnapshot: OpenFile['uncommittedEntriesSnapshot']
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
  onSnapshotShown,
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
  onSnapshotShown: (snapshot: OpenFile['uncommittedEntriesSnapshot']) => void
  /** Resolve rows again after mounting with a previewed or claimed draft. */
  onViewSeedConsumed: () => void
  viewStateKey: string
}): CombinedDiffViewRestore {
  const { worktreeId, uncommittedEntriesSnapshot } = file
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
    lease.setSections = setSections
    memoryLeaseRef.current = lease
    return () => releaseCombinedDiffView(lease)
  }, [
    isAllMode,
    isSuccessionScopeOpen,
    setSections,
    successionContentKey,
    successionScopeId,
    viewStateKey,
    worktreeId
  ])

  // Cache sections and scroll by pane so remount restores them before repaint.
  const initializedEntryStateRef = useRef<InitializedEntryState | null>(null)
  useLayoutEffect(() => {
    onSnapshotShown(uncommittedEntriesSnapshot)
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
      (!shouldAutoReloadFromGitStatus || previousView.entrySet.entries === entries) &&
      !replacesFollowedList(
        previousView.listSnapshot,
        uncommittedEntriesSnapshot,
        sectionsRef.current
      )
    ) {
      previousView.listSnapshot = uncommittedEntriesSnapshot
      return
    }
    initializedEntryStateRef.current = {
      viewStateKey,
      ownerKey,
      sourceKey,
      entrySet,
      listSnapshot: uncommittedEntriesSnapshot
    }
    let requiresFreshSections = previousView !== null && !sameSource
    // Clicking View all again reads every row anew, so only the same list keeps its loaded rows.
    if (
      sameSource &&
      previousView.listSnapshot === uncommittedEntriesSnapshot &&
      previousView.entrySet.hasUncommittedEntriesSnapshot &&
      updateSnapshotRows({
        anchor: scrollAnchorRef.current,
        entrySet,
        registry: {
          deferredLoadRequestsRef,
          loadedIndicesRef,
          pendingIndexOidReloadsRef,
          reloadTimersRef,
          requestSectionReloadRef,
          sectionLoadTokensRef,
          sectionsRef,
          supersededLoadIndicesRef
        },
        setSectionHeights,
        setSections
      })
    ) {
      return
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
      (cached.sections.length > 0 || entries.length === 0) &&
      !replacesFollowedList(cached.listSnapshot, uncommittedEntriesSnapshot, cached.sections)
    const restored =
      cached &&
      restoreCachedRows({
        cached,
        canRestoreCachedSections: Boolean(canRestoreCachedSections),
        entrySet,
        // Only a mount continues the remembered rows, and only for the list they belong to.
        listSnapshot: initializedEntryState ? undefined : uncommittedEntriesSnapshot
      })
    if (cached && restored) {
      sectionsRef.current = restored.sections
      setSections(restored.sections)
      setSectionHeights(restored.sectionHeights)
      loadedIndicesRef.current = restored.loadedIndices
      loadingIndicesRef.current.clear()
      pendingIndexOidReloadsRef.current.clear()
      scrollOffsetRef.current = memory?.scrollTop ?? 0
      scrollAnchorRef.current = memory?.scrollAnchor ?? null
      keepAnchorInList(scrollAnchorRef.current, cached.sections, restored.sections)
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
    uncommittedEntriesSnapshot,
    onSnapshotShown,
    onViewSeedConsumed,
    viewSeed,
    ownerKey,
    sourceKey,
    viewStateKey
  ])

  const invalidateViewStateCache = useCallback((index: number): void => {
    markCombinedDiffSectionUnread(memoryLeaseRef.current, index)
  }, [])

  return {
    invalidateViewStateCache,
    memoryLeaseRef,
    scrollAnchorRef,
    scrollOffsetRef
  }
}
