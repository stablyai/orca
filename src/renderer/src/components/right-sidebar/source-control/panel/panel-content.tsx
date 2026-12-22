import { useMemo, useRef, type ReactNode } from 'react'
import { useStickyFilterScroll } from './filter-results-scroll'
import { useGitCommitActionsSupport } from '@/runtime/source-control/git/git-commit-actions-capability'
import { shouldShowSourceControlCompareUnavailableCard } from './header-toolbar'
import { shouldRenderCommitArea } from '../commit/component-gates'
import { SourceControlBranchSection, branchSectionCountTitle } from '../listing/branch-section'
import { SourceControlContentStatus, SourceControlFilterFeedback } from '../listing/content-status'
import { SourceControlUncommittedSections } from '../listing/uncommitted-sections'
import { getWorkingTreeAbsentPaths } from '../listing/working-tree-absent-paths'
import { CompareUnavailable } from '../sync/compare-summary'
import { SourceControlCommitSurface } from './commit-surface'
import { SourceControlActiveFilterStrip } from './file-filter-controls'
import { SourceControlForkPushNotice } from './fork-push-notice'
import type { SourceControlPanelReadyProps } from './panel-props'
import { useTranslate } from '@/i18n/use-translate'
import { CommitScopeFilesStatus } from './commit-scope-files-status'
import { useIsSourceControlCard } from './worktree-scope'
import { cn } from '@/lib/class-names'

const noCommentCount = () => 0

export function SourceControlPanelContent({
  fileListHeader = null,
  ...props
}: SourceControlPanelReadyProps & { fileListHeader?: ReactNode }) {
  const { activeWorktree, currentWorktreeId, model, worktreePath } = props
  const embedded = useIsSourceControlCard()
  const t = useTranslate()
  const commitFilesHeaderRef = useRef<HTMLButtonElement>(null)
  const fileListHeaderRef = useRef<HTMLDivElement>(null)
  const {
    activeConnectionId,
    activeOpenRowKeys,
    branchEntries,
    branchSummary,
    changeScope,
    clearFilterExcludePattern,
    collapsedSections,
    commitScopeFiles,
    collapsedTreeDirs,
    conflictOperation,
    getDiffCommentCount,
    displaySections,
    entries,
    expandedSubmoduleKeys,
    fileFilterState,
    fileListScrollElement,
    filterExcludeEnabled = true,
    filterExcludePattern = '',
    filterExpanded,
    filterQuery,
    filteredBranchEntries,
    handleContextMenu,
    handleOpenDiff,
    handleResolveConflictsWithAI,
    handleSelect,
    handleResolveConflict,
    handleStage,
    handleStageAllPaths,
    handleStageSectionPaths,
    handleStageWorktreeChanges,
    handleUnstage,
    handleUnstagePaths,
    hasUncommittedEntries,
    hiddenScopedFileCount = 0,
    isResolvingConflictsWithAI,
    isCheckingRecoveryAdmission,
    isExecutingBulk,
    normalizedFilter,
    openAllDiffs,
    openBranchAllDiffs,
    openCommitFile,
    openCommittedDiff,
    openHistoryCommitDiff,
    openConflictReview,
    refreshActiveGitStatus,
    refreshBranchCompare,
    repositoryHuge,
    requestDiscardAllInArea,
    requestDiscardEntry,
    requestDiscardPaths,
    retryCommitScopeFiles,
    revealInExplorer,
    selectedKeySet,
    setBaseRefDialogOpen,
    setFilterExpanded,
    setFilterQuery,
    sourceControlAiActionsVisible,
    sourceControlViewMode,
    statusReadError,
    toggleFilterExcludeEnabled,
    toggleSection,
    toggleSubmodule,
    toggleTreeDir,
    totalBranchEntryCount,
    totalScopedFileCount = 0,
    unresolvedConflictReviewEntries,
    unresolvedConflicts,
    unfilteredDisplaySectionsById,
    visibleBranchTreeRows,
    visibleListRowsBySection,
    visibleScopedFileCount = 0,
    visibleTreeRowsBySection
  } = model

  const recovery = useGitCommitActionsSupport(
    conflictOperation === 'revert' ? model.activeRepoTarget : null
  )
  const workingTreeAbsentPaths = useMemo(() => getWorkingTreeAbsentPaths(entries), [entries])
  const hasFilteredUncommittedEntries = displaySections.length > 0
  const hasFilteredBranchEntries = filteredBranchEntries.length > 0
  const scopeKind = changeScope.kind
  const currentCommitFiles =
    changeScope.kind === 'commit' && commitScopeFiles?.commitId === changeScope.commit.id
      ? commitScopeFiles
      : null
  // A commit's files still loading must not read as "No matching files" under a filter.
  const commitFilesPending = scopeKind === 'commit' && currentCommitFiles?.status !== 'ready'
  const stickyFileListHeader = fileListHeader !== null && !embedded
  const stickyFilterActive = stickyFileListHeader && Boolean(normalizedFilter || filterExpanded)
  const filterSpacerRef = useStickyFilterScroll(
    fileListHeaderRef,
    fileListScrollElement,
    normalizedFilter,
    stickyFilterActive
  )
  const commitSurfaceShown =
    scopeKind !== 'commit' &&
    shouldRenderCommitArea(unresolvedConflicts.length, conflictOperation, recovery.supported)
  const showGenericEmptyState =
    scopeKind === 'all' &&
    statusReadError === undefined &&
    !hasUncommittedEntries &&
    branchSummary?.status === 'ready' &&
    branchEntries.length === 0
  const hasFilterQuery = Boolean(filterQuery.trim())
  const hasExcludePattern = Boolean(filterExcludePattern.trim())
  const filterStatusStrip = !fileFilterState.tooLarge ? (
    <SourceControlActiveFilterStrip
      filterActive={Boolean(fileFilterState.isActive)}
      hasQuery={hasFilterQuery}
      hasExcludePattern={hasExcludePattern}
      excludeEnabled={filterExcludeEnabled}
      visibleCount={visibleScopedFileCount}
      totalCount={totalScopedFileCount}
      hiddenCount={hiddenScopedFileCount}
      filterExpanded={filterExpanded}
      onExpand={() => setFilterExpanded(true)}
      onClearQuery={() => setFilterQuery('')}
      onToggleExcludeEnabled={toggleFilterExcludeEnabled}
      onClearExcludePattern={clearFilterExcludePattern}
    />
  ) : null

  return (
    <>
      <SourceControlContentStatus
        unresolvedConflictCount={unresolvedConflictReviewEntries.length}
        conflictOperation={conflictOperation}
        sourceControlAiActionsVisible={sourceControlAiActionsVisible}
        isRecoveryBusy={isCheckingRecoveryAdmission || isResolvingConflictsWithAI}
        onResolveWithAi={() => void handleResolveConflictsWithAI()}
        onReviewConflicts={() => {
          openConflictReview(
            currentWorktreeId,
            worktreePath,
            unresolvedConflictReviewEntries,
            'live-summary'
          )
        }}
        repositoryHuge={repositoryHuge}
        statusReadError={statusReadError}
        worktreeId={currentWorktreeId}
        onRetryStatus={refreshActiveGitStatus}
        onStageAllChanges={handleStageWorktreeChanges}
        isExecutingBulk={isExecutingBulk}
        showGenericEmptyState={showGenericEmptyState}
        normalizedFilter={normalizedFilter}
        branchBaseRef={branchSummary?.baseRef ?? null}
        filterTooLarge={fileFilterState.tooLarge}
        hasFilteredUncommittedEntries={hasFilteredUncommittedEntries}
        hasFilteredBranchEntries={hasFilteredBranchEntries || commitFilesPending}
        filterQuery={filterQuery}
        excludePattern={filterExcludePattern}
        excludeEnabled={filterExcludeEnabled}
        totalScopedFileCount={totalScopedFileCount}
        onClearFilterQuery={() => setFilterQuery('')}
        onToggleExcludeEnabled={toggleFilterExcludeEnabled}
        filterFeedbackInline={!fileListHeader}
      />

      {/* Keep CommitArea through clean/mid-commit states (#1448); only active conflict operations replace the action surface. */}
      <SourceControlForkPushNotice pushTarget={activeWorktree.pushTarget ?? null} />

      {commitSurfaceShown && (
        <SourceControlCommitSurface {...props} showGenericEmptyState={showGenericEmptyState} />
      )}

      {fileListHeader ? (
        <div
          ref={fileListHeaderRef}
          // Marks where the scroller's scroll-margin rule starts (see panel-ready).
          data-file-list-header={embedded ? undefined : ''}
          className={cn(
            // Sticky in the selected panel so its tools stay in reach while the list scrolls;
            // -top-1 cancels the scroller's pt-1 so rows cannot show above it.
            !embedded && 'sticky -top-1 z-10 bg-sidebar'
          )}
        >
          {fileListHeader}
          {filterStatusStrip}
        </div>
      ) : (
        filterStatusStrip
      )}

      {fileListHeader ? (
        <SourceControlFilterFeedback
          normalizedFilter={normalizedFilter}
          filterTooLarge={fileFilterState.tooLarge}
          hasFilteredUncommittedEntries={hasFilteredUncommittedEntries}
          hasFilteredBranchEntries={hasFilteredBranchEntries || commitFilesPending}
          filterQuery={filterQuery}
          excludePattern={filterExcludePattern}
          excludeEnabled={filterExcludeEnabled}
          totalScopedFileCount={totalScopedFileCount}
          onClearFilterQuery={setFilterQuery ? () => setFilterQuery('') : undefined}
          onToggleExcludeEnabled={toggleFilterExcludeEnabled}
        />
      ) : null}

      {hasFilteredUncommittedEntries && (
        <SourceControlUncommittedSections
          displaySections={displaySections}
          unfilteredDisplaySectionsById={unfilteredDisplaySectionsById}
          normalizedFilter={normalizedFilter}
          collapsedSections={collapsedSections}
          toggleSection={toggleSection}
          onViewSection={(sectionViewAction) => {
            if (sectionViewAction.kind === 'conflict-review') {
              openConflictReview(
                currentWorktreeId,
                worktreePath,
                sectionViewAction.entries,
                'live-summary'
              )
            } else {
              openAllDiffs(
                currentWorktreeId,
                worktreePath,
                undefined,
                sectionViewAction.area,
                sectionViewAction.entries
              )
            }
          }}
          isExecutingBulk={isExecutingBulk}
          requestDiscardAllInArea={requestDiscardAllInArea}
          handleStageAllPaths={handleStageAllPaths}
          handleStageSectionPaths={handleStageSectionPaths}
          handleUnstagePaths={handleUnstagePaths}
          sourceControlViewMode={sourceControlViewMode}
          visibleTreeRowsBySection={visibleTreeRowsBySection}
          visibleListRowsBySection={visibleListRowsBySection}
          fileListScrollElement={fileListScrollElement}
          collapsedTreeDirs={collapsedTreeDirs}
          toggleTreeDir={toggleTreeDir}
          requestDiscardPaths={requestDiscardPaths}
          expandedSubmoduleKeys={expandedSubmoduleKeys}
          toggleSubmodule={toggleSubmodule}
          currentWorktreeId={currentWorktreeId}
          worktreePath={worktreePath}
          selectedKeySet={selectedKeySet}
          activeOpenRowKeys={activeOpenRowKeys}
          handleSelect={handleSelect}
          handleContextMenu={handleContextMenu}
          revealInExplorer={revealInExplorer}
          activeConnectionId={activeConnectionId}
          handleOpenDiff={handleOpenDiff}
          handleStage={handleStage}
          handleResolveConflict={handleResolveConflict}
          handleUnstage={handleUnstage}
          requestDiscardEntry={requestDiscardEntry}
          getDiffCommentCount={getDiffCommentCount}
          workingTreeAbsentPaths={workingTreeAbsentPaths}
        />
      )}

      {scopeKind === 'uncommitted' &&
      !hasUncommittedEntries &&
      !hasFilterQuery &&
      statusReadError === undefined ? (
        <div className="px-4 py-3 text-xs text-muted-foreground">
          {t(
            'auto.components.right.sidebar.SourceControl.scopeNoUncommitted',
            'No uncommitted changes.'
          )}
        </div>
      ) : null}

      {scopeKind === 'all' &&
      shouldShowSourceControlCompareUnavailableCard(
        branchSummary,
        hasUncommittedEntries,
        branchEntries.length > 0,
        hasFilterQuery
      ) &&
      branchSummary ? (
        <CompareUnavailable
          summary={branchSummary}
          onChangeBaseRef={() => setBaseRefDialogOpen(true)}
          onRetry={() => void refreshBranchCompare()}
        />
      ) : null}

      {scopeKind === 'all' && branchSummary?.status === 'ready' && hasFilteredBranchEntries && (
        <SourceControlBranchSection
          label={t('auto.components.right.sidebar.SourceControl.d7ae61269b', 'Committed')}
          totalCount={normalizedFilter ? branchEntries.length : undefined}
          countTitle={branchSectionCountTitle(
            t,
            branchSummary,
            filteredBranchEntries.length,
            branchEntries.length
          )}
          sectionKey="branch"
          onViewAll={() => openBranchAllDiffs(currentWorktreeId, worktreePath, branchSummary)}
          activeOpenRowKeys={activeOpenRowKeys}
          filteredBranchEntries={filteredBranchEntries}
          collapsedSections={collapsedSections}
          toggleSection={toggleSection}
          sourceControlViewMode={sourceControlViewMode}
          visibleBranchTreeRows={visibleBranchTreeRows}
          fileListScrollElement={fileListScrollElement}
          collapsedTreeDirs={collapsedTreeDirs}
          toggleTreeDir={toggleTreeDir}
          currentWorktreeId={currentWorktreeId}
          worktreePath={worktreePath}
          revealInExplorer={revealInExplorer}
          activeConnectionId={activeConnectionId}
          openEntry={openCommittedDiff}
          getDiffCommentCount={getDiffCommentCount}
          workingTreeAbsentPaths={workingTreeAbsentPaths}
        />
      )}

      {changeScope.kind === 'commit' ? (
        <SourceControlBranchSection
          label={t('auto.components.right.sidebar.SourceControl.scopeCommitFiles', 'Files')}
          totalCount={normalizedFilter ? totalBranchEntryCount : undefined}
          sectionKey="commit"
          headerButtonRef={commitFilesHeaderRef}
          // The whole-commit diff, as View all opens it for the other sections.
          onViewAll={
            currentCommitFiles?.status === 'ready' && currentCommitFiles.entries.length > 0
              ? () => void openHistoryCommitDiff(changeScope.commit)
              : undefined
          }
          activeOpenRowKeys={activeOpenRowKeys}
          filteredBranchEntries={filteredBranchEntries}
          collapsedSections={collapsedSections}
          toggleSection={toggleSection}
          sourceControlViewMode={sourceControlViewMode}
          visibleBranchTreeRows={visibleBranchTreeRows}
          fileListScrollElement={fileListScrollElement}
          collapsedTreeDirs={collapsedTreeDirs}
          toggleTreeDir={toggleTreeDir}
          currentWorktreeId={currentWorktreeId}
          worktreePath={worktreePath}
          revealInExplorer={revealInExplorer}
          activeConnectionId={activeConnectionId}
          openEntry={(entry, event) => openCommitFile(changeScope.commit, entry, event)}
          // Review notes belong to working-tree diffs, not to a past commit's rows.
          getDiffCommentCount={noCommentCount}
          workingTreeAbsentPaths={workingTreeAbsentPaths}
        >
          {commitFilesPending ||
          (!hasFilteredBranchEntries && (!normalizedFilter || totalBranchEntryCount === 0)) ? (
            <CommitScopeFilesStatus
              files={currentCommitFiles}
              onRetry={(button) =>
                retryCommitScopeFiles(() => {
                  if (button.ownerDocument.activeElement === button) {
                    commitFilesHeaderRef.current?.focus({ preventScroll: true })
                  }
                })
              }
            />
          ) : null}
        </SourceControlBranchSection>
      ) : null}

      {stickyFilterActive ? (
        // Height is fitted by useStickyFilterScroll so the stuck header never moves while filtering.
        <div ref={filterSpacerRef} aria-hidden="true" className="shrink-0" />
      ) : null}
    </>
  )
}
