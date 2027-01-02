import { editorViewPlacement } from '@/store/slices/editor/tabs/editor-view-placement'
import React, { useCallback, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { useWorkspaceFileBrowserActionPredicate } from '@/lib/browser/documents/file-preview'
import { useVisibleWorktreeDiffComments } from '../../diff-comments/use-visible-worktree-diff-comments'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import '@/lib/editor/monaco/monaco-setup'
import type { DiffSection } from '../diff/sections/diff-section-types'
import {
  EMPTY_GIT_BRANCH_ENTRIES,
  EMPTY_GIT_STATUS_ENTRIES,
  useCombinedDiffEntrySet
} from './resolve-changes/use-combined-diff-entry-set'
import { useCombinedDiffSectionIndexMap } from './resolve-changes/use-combined-diff-section-index-map'
import { useCombinedDiffSectionRowKeys } from './resolve-changes/use-combined-diff-section-row-keys'
import { useCombinedDiffSectionLoadRegistry } from './load-sections/combined-diff-section-load-registry'
import { useCombinedDiffSectionLoader } from './load-sections/use-combined-diff-section-loader'
import { useCombinedDiffSectionRetry } from './load-sections/use-combined-diff-section-retry'
import { useCombinedDiffStaleBaselineRefresh } from './load-sections/use-combined-diff-stale-baseline-refresh'
import { useCombinedDiffSectionRevalidation } from './load-sections/use-combined-diff-section-revalidation'
import { useCombinedDiffViewPersist } from './remember-view/use-combined-diff-view-persist'
import { useCombinedDiffViewRestore } from './remember-view/use-combined-diff-view-restore'
import { buildCombinedDiffViewTabSuccession } from './remember-view/combined-diff-view-tab-scope'
import { readCombinedDiffViewSeed } from './remember-view/combined-diff-view-seed'
import { useCombinedDiffDirectScrollInput } from './scroll-viewport/use-combined-diff-direct-scroll-input'
import { useCombinedDiffScrollAnchors } from './scroll-viewport/use-combined-diff-scroll-anchors'
import { useCombinedDiffScrollPersistence } from './scroll-viewport/use-combined-diff-scroll-persistence'
import { useCombinedDiffScrollbar } from './scroll-viewport/use-combined-diff-scrollbar'
import { useCombinedDiffVirtualizer } from './scroll-viewport/use-combined-diff-virtualizer'
import { CombinedDiffSearch } from './search/CombinedDiffSearch'
import { CombinedDiffSectionList } from './scroll-viewport/combined-diff-section-list'
import { CombinedDiffFileTree } from './browse-files/combined-diff-file-tree'
import { useCombinedDiffTreeNavigation } from './browse-files/use-combined-diff-tree-navigation'
import { CombinedDiffCommitHeader } from './review-controls/combined-diff-commit-header'
import { CombinedDiffToolbar } from './review-controls/combined-diff-toolbar'
import {
  CombinedDiffNoChangesEmptyState,
  CombinedDiffSkippedConflictNotice,
  CombinedDiffSkippedConflictsEmptyState
} from './review-controls/combined-diff-skipped-conflicts'
import { useCombinedDiffSectionActions } from './review-controls/use-combined-diff-section-actions'
import { useCombinedDiffViewPreferences } from './review-controls/use-combined-diff-view-preferences'
import { useElementSize } from '@/hooks/use-element-size'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { appStoreActions } from '@/store/actions'

export default function CombinedDiffViewer({
  file,
  isVisible = true,
  viewStateKey,
  viewStateScopeId
}: {
  file: OpenFile
  isVisible?: boolean
  viewStateKey: string
  viewStateScopeId?: string
}): React.JSX.Element {
  const combinedDiffFileTreeVisibleByDefault = useAppStoreKey(
    'settings',
    (settings) => settings?.combinedDiffFileTreeVisibleByDefault
  )
  const diffDefaultView = useAppStoreKey('settings', (settings) => settings?.diffDefaultView)
  const diffShowWhitespace = useAppStoreKey('settings', (settings) => settings?.diffShowWhitespace)
  const diffWordWrap = useAppStoreKey('settings', (settings) => settings?.diffWordWrap)
  const gitStatusEntries = useAppStoreEntry(
    'gitStatusByWorktree',
    file.worktreeId,
    (entry) => entry ?? EMPTY_GIT_STATUS_ENTRIES
  )
  const liveBranchEntries = useAppStoreEntry(
    'gitBranchChangesByWorktree',
    file.worktreeId,
    (entry) => entry ?? EMPTY_GIT_BRANCH_ENTRIES
  )
  const branchSummary = useAppStoreEntry('gitBranchCompareSummaryByWorktree', file.worktreeId)
  const openConflictReview = appStoreActions.openConflictReview
  const updateSettings = appStoreActions.updateSettings
  // The notes of the copy this diff was read from (the file's server when it names one).
  const notesView = useVisibleWorktreeDiffComments(file.worktreeId, file)
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', file.worktreeId)
  const canOpenWorkspaceFileBrowserForPath = useWorkspaceFileBrowserActionPredicate(file.worktreeId)
  const isDark = useDocumentDarkTheme()

  const [sections, setSections] = useState<DiffSection[]>([])
  const [sectionHeights, setSectionHeights] = useState<Record<number, number>>({})
  const [generation, setGeneration] = useState(0)
  // Bump to put the list back at its remembered place.
  const [scrollRestoreCount, setScrollRestoreCount] = useState(0)
  const requestScrollRestore = useCallback(() => setScrollRestoreCount((count) => count + 1), [])
  const [programmaticScrollMarks] = useState(createProgrammaticScrollMarks)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  const registry = useCombinedDiffSectionLoadRegistry(sections)
  const succession = buildCombinedDiffViewTabSuccession(file.id, viewStateScopeId)
  // One read seeds both hooks from the same remembered view.
  const [viewSeed] = useState(() =>
    readCombinedDiffViewSeed(
      viewStateKey,
      file.worktreeId,
      succession,
      file.uncommittedEntriesSnapshot
    )
  )
  const [viewSeedConsumed, setViewSeedConsumed] = useState(false)
  const markViewSeedConsumed = useCallback(() => setViewSeedConsumed(true), [])
  const [shownSnapshot, setShownSnapshot] = useState(file.uncommittedEntriesSnapshot)
  const entrySet = useCombinedDiffEntrySet({
    file,
    gitStatusEntries,
    liveBranchEntries,
    sectionsRef: registry.sectionsRef,
    shownSnapshot,
    viewSeed,
    viewSeedConsumed
  })
  const preferences = useCombinedDiffViewPreferences({
    combinedDiffFileTreeVisibleByDefault,
    diffDefaultView,
    diffShowWhitespace,
    diffWordWrap,
    registry,
    setSections,
    updateSettings
  })
  const restore = useCombinedDiffViewRestore({
    entrySet,
    file,
    gitStatusEntries,
    registry,
    setGeneration,
    setSectionHeights,
    setSections,
    succession,
    viewSeed,
    onSnapshotShown: setShownSnapshot,
    onViewSeedConsumed: markViewSeedConsumed,
    viewStateKey
  })
  const { loadSection, loadDeferredSection } = useCombinedDiffSectionLoader({
    entrySet,
    file,
    isVisible,
    generation,
    registry,
    sectionCount: sections.length,
    setSectionHeights,
    setSections
  })
  const { ensureSectionLoaded, requestSectionReload, retrySection } = useCombinedDiffSectionRetry({
    invalidateViewStateCache: restore.invalidateViewStateCache,
    registry,
    setSectionHeights,
    setSections
  })

  // Share one incremental scan across virtualizer keys, restore signals and toolbar collapse state.
  const sectionRowKeys = useCombinedDiffSectionRowKeys({ generation, sections })
  useCombinedDiffStaleBaselineRefresh({ baselineReloads: sectionRowKeys.baselineReloads, registry })
  const sectionIndexByKey = useCombinedDiffSectionIndexMap({
    entrySignature: entrySet.entrySignature,
    sections
  })
  const { endDirectScrollInput, hasDirectScrollInput, markDirectScrollInput } =
    useCombinedDiffDirectScrollInput()
  const {
    cleanupActiveScrollbarDrag,
    handleScrollbarPointerDown,
    scrollbarTrackRef,
    scrollbarThumbRef,
    updateScrollbar
  } = useCombinedDiffScrollbar({ markDirectScrollInput, scrollContainerRef })
  const { ref: noticeRef, size: noticeSize } = useElementSize<HTMLDivElement>()
  const noticeHeight = noticeSize?.height ?? 0
  const virtualizer = useCombinedDiffVirtualizer({
    generation,
    programmaticScrollMarks,
    renderedIndicesRef: registry.renderedIndicesRef,
    rowKeys: sectionRowKeys.rowKeys,
    scrollContainerRef,
    scrollMargin: noticeHeight,
    scrollOffsetRef: restore.scrollOffsetRef,
    sectionHeights,
    sections,
    sideBySide: preferences.sideBySide
  })
  const anchors = useCombinedDiffScrollAnchors({
    endDirectScrollInput,
    generation,
    hasDirectScrollInput,
    programmaticScrollMarks,
    requestScrollRestore,
    scrollAnchorRef: restore.scrollAnchorRef,
    scrollContainerRef,
    scrollOffsetRef: restore.scrollOffsetRef,
    scrollRestoreCount,
    sectionIndexByKey,
    sections,
    sectionsRef: registry.sectionsRef,
    sideBySide: preferences.sideBySide,
    structureRevision: sectionRowKeys.structureRevision,
    totalSize: noticeHeight + virtualizer.getTotalSize(),
    memoryLeaseRef: restore.memoryLeaseRef,
    virtualizer
  })

  const { holdToggledSection } = anchors
  const toggleSection = useCallback(
    (index: number) => {
      const section = registry.sectionsRef.current[index]
      const shouldLoadAfterExpand = section?.collapsed ?? false
      if (section) {
        holdToggledSection(section)
      }
      setSections((prev) =>
        prev.map((s, i) => (i === index ? { ...s, collapsed: !s.collapsed } : s))
      )
      if (shouldLoadAfterExpand) {
        registry.loadSchedulerRef.current.request(index)
      }
    },
    [holdToggledSection, registry.loadSchedulerRef, registry.sectionsRef]
  )

  const treeNavigation = useCombinedDiffTreeNavigation({
    ensureSectionLoaded,
    entrySignature: entrySet.entrySignature,
    scrollToIndex: anchors.scrollToSectionIndex,
    sectionIndexByKey,
    sections,
    sectionsRef: registry.sectionsRef,
    toggleSection,
    treeMode: entrySet.treeMode
  })
  const combinedGitStatusSignature = useCombinedDiffSectionRevalidation({
    file,
    gitStatusEntries,
    hasUncommittedEntriesSnapshot: entrySet.hasUncommittedEntriesSnapshot,
    registry,
    requestSectionReload,
    sectionIndexByKeyRef: treeNavigation.sectionIndexByKeyRef,
    sectionEntries: entrySet.entries,
    setSections,
    shouldAutoReloadFromGitStatus: entrySet.shouldAutoReloadFromGitStatus,
    treeMode: entrySet.treeMode
  })
  const {
    handleSectionSaveRef,
    modifiedEditorsRef,
    openSection,
    openSectionPreview,
    openAlternateDiff
  } = useCombinedDiffSectionActions({
    activeGroupId,
    viewStateScopeId,
    branchSummary,
    branchCompare: entrySet.branchCompare,
    canOpenWorkspaceFileBrowserForPath,
    commitCompare: entrySet.commitCompare,
    file,
    isAllMode: entrySet.isAllMode,
    isBranchMode: entrySet.isBranchMode,
    isCommitMode: entrySet.isCommitMode,
    isVisible,
    sections,
    sectionsRef: registry.sectionsRef,
    setSections
  })

  useCombinedDiffViewPersist({
    combinedGitStatusSignature,
    entryCount: entrySet.entries.length,
    entrySignature: entrySet.entrySignature,
    listSnapshot: file.uncommittedEntriesSnapshot,
    loadedIndicesRef: registry.loadedIndicesRef,
    memoryLeaseRef: restore.memoryLeaseRef,
    scrollContainerRef,
    sectionHeights,
    sections,
    viewStateKey
  })
  useCombinedDiffScrollPersistence({
    anchors,
    entrySignature: entrySet.entrySignature,
    hasDirectScrollInput,
    memoryLeaseRef: restore.memoryLeaseRef,
    programmaticScrollMarks,
    requestScrollRestore,
    scrollContainerRef,
    scrollOffsetRef: restore.scrollOffsetRef,
    sectionCount: sections.length,
    sectionHeights,
    sections,
    updateScrollbar,
    viewStateKey
  })

  const setScrollContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollContainerRef.current = node
      if (node === null) {
        cleanupActiveScrollbarDrag()
        return
      }
      window.requestAnimationFrame(updateScrollbar)
    },
    [cleanupActiveScrollbarDrag, updateScrollbar]
  )

  const skippedConflicts = file.skippedConflicts
  const reviewSkippedConflicts = useCallback(() => {
    openConflictReview(
      file.worktreeId,
      file.filePath,
      (skippedConflicts ?? []).map((entry) => ({
        path: entry.path,
        conflictKind: entry.conflictKind
      })),
      'combined-diff-exclusion',
      editorViewPlacement(useAppStore.getState(), file, viewStateScopeId)
    )
  }, [file, viewStateScopeId, openConflictReview, skippedConflicts])

  const commitHeader =
    entrySet.isCommitMode && entrySet.commitCompare ? (
      <CombinedDiffCommitHeader commitCompare={entrySet.commitCompare} />
    ) : null

  const toolbar = (
    <CombinedDiffToolbar
      activeGroupId={activeGroupId}
      allSectionsCollapsed={sectionRowKeys.allSectionsCollapsed}
      branchCompare={entrySet.branchCompare}
      commitCompare={entrySet.commitCompare}
      commentOwner={notesView.owner}
      diffCommentsForWorktree={notesView.comments}
      diffShowWhitespace={diffShowWhitespace}
      diffWordWrap={diffWordWrap}
      file={file}
      viewStateScopeId={viewStateScopeId}
      fileTreeCollapsed={preferences.fileTreeCollapsed}
      isAllMode={entrySet.isAllMode}
      isBranchMode={entrySet.isBranchMode}
      isCommitMode={entrySet.isCommitMode}
      onOpenAlternateDiff={openAlternateDiff}
      onShowFileTree={() => preferences.setFileTreeCollapsed(false)}
      sectionCount={sections.length}
      setAllSectionsCollapsed={preferences.setAllSectionsCollapsed}
      sideBySide={preferences.sideBySide}
      toggleDiffShowWhitespace={preferences.toggleDiffShowWhitespace}
      toggleDiffWordWrap={preferences.toggleDiffWordWrap}
      toggleSideBySide={preferences.toggleSideBySide}
    />
  )

  if (sections.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {toolbar}
        {skippedConflicts?.length ? (
          <CombinedDiffSkippedConflictsEmptyState
            commitHeader={commitHeader}
            onReviewConflicts={reviewSkippedConflicts}
            skippedConflicts={skippedConflicts}
          />
        ) : (
          <CombinedDiffNoChangesEmptyState commitHeader={commitHeader} />
        )}
      </div>
    )
  }

  const skippedConflictNotice = skippedConflicts?.length ? (
    // flow-root counts the notice's margin in the measured height.
    <div ref={noticeRef} className="flow-root">
      <CombinedDiffSkippedConflictNotice
        onReviewConflicts={reviewSkippedConflicts}
        skippedConflicts={skippedConflicts}
      />
    </div>
  ) : null

  return (
    <CombinedDiffSearch
      key={viewStateKey}
      toolbar={toolbar}
      isVisible={isVisible}
      generation={generation}
      registry={registry}
      sections={sections}
      sectionIndexByKey={sectionIndexByKey}
      showWhitespace={diffShowWhitespace}
      sideBySide={preferences.sideBySide}
      toggleSection={toggleSection}
      scrollToIndex={anchors.scrollToSectionIndex}
      markDirectScrollInput={markDirectScrollInput}
      viewport={scrollContainerRef}
    >
      {commitHeader}
      <div className="flex min-h-0 flex-1">
        <CombinedDiffFileTree
          mode={entrySet.treeMode}
          worktreePath={file.filePath}
          sourceWorkspaceId={file.worktreeId}
          entries={entrySet.entries}
          sectionIndexByKey={treeNavigation.sectionIndexByKey}
          activeSectionKey={treeNavigation.activeTreeSectionKey}
          viewedSectionKeys={treeNavigation.viewedSectionKeys}
          collapsed={preferences.fileTreeCollapsed}
          onCollapsedChange={preferences.setFileTreeCollapsed}
          onNavigate={treeNavigation.handleTreeNavigate}
        />
        <CombinedDiffSectionList
          activeGroupId={activeGroupId}
          canOpenWorkspaceFileBrowserForPath={canOpenWorkspaceFileBrowserForPath}
          commentOwner={notesView.owner}
          diffCommentsForWorktree={notesView.comments}
          file={file}
          handleSectionSaveRef={handleSectionSaveRef}
          isAllMode={entrySet.isAllMode}
          isBranchMode={entrySet.isBranchMode}
          isCommitMode={entrySet.isCommitMode}
          isDark={isDark}
          loadSection={loadSection}
          loadDeferredSection={loadDeferredSection}
          markDirectScrollInput={markDirectScrollInput}
          modifiedEditorsRef={modifiedEditorsRef}
          onScrollbarPointerDown={handleScrollbarPointerDown}
          openSection={openSection}
          openSectionPreview={openSectionPreview}
          retrySection={retrySection}
          scrollbarTrackRef={scrollbarTrackRef}
          scrollbarThumbRef={scrollbarThumbRef}
          sectionHeights={sectionHeights}
          sections={sections}
          setScrollContainerRef={setScrollContainerRef}
          setSectionHeights={setSectionHeights}
          setSections={setSections}
          sideBySide={preferences.sideBySide}
          skippedConflictNotice={skippedConflictNotice}
          toggleSection={toggleSection}
          virtualizer={virtualizer}
        />
      </div>
    </CombinedDiffSearch>
  )
}
