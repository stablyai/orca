import { useCallback, useEffect, useMemo } from 'react'
import { deriveSourceControlPushRecovery } from '../sync/push-recovery'
import { isSourceControlSplitOpenModifier, type SourceControlRowOpenEvent } from './split-open'
import { useSourceControlSelection } from './use-selection'
import { useSourceControlSubmoduleStatus } from './use-submodule-status'
import type { SourceControlActionError } from '../sync/action-error'
import { useSourceControlBulkActions } from '../commit/use-bulk-actions'
import type { SourceControlPanelViewState } from '../panel/use-panel-view-state'
import { useSourceControlGitHistory } from '../sync/use-git-history'
import type { SourceControlStatusRefresh } from '../sync/use-status-refresh'
import { useSourceControlFileProjection } from './use-file-projection'
import { useActiveOpenFileSignature, useSourceControlRowOpening } from './use-row-opening'
import { getActiveOpenFilePath } from './active-open-file-keys'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import type { SourceControlWorktreeContext } from './use-worktree-context'
import {
  changeScopeKey,
  type SourceControlChangeScope,
  type SourceControlCommitScopeFiles
} from '../panel/change-scope'

export function useSourceControlFileListing({
  activeRemoteActionSequence,
  activeRepoTarget,
  activeWorktreeId,
  branchEntries,
  branchName,
  branchSummary,
  changeScope,
  collapsedSections,
  collapsedTreeDirs,
  commitScopeFiles,
  compareBaseRef,
  entries,
  filterQuery,
  headOid,
  isBranchVisible,
  isFolder,
  isGitHistoryNeeded,
  isMac,
  refreshActiveGitStatusAfterMutation,
  remoteActionError,
  repositoryHuge,
  rightSidebarTab,
  sourceControlGroupOrder,
  sourceControlRef,
  sourceControlViewMode,
  worktreeMap,
  worktreePath
}: {
  activeRemoteActionSequence: number | null
  activeRepoTarget: SourceControlWorktreeContext['activeRepoTarget']
  activeWorktreeId: string | null
  branchEntries: SourceControlWorktreeContext['branchEntries']
  branchName: string
  branchSummary: SourceControlWorktreeContext['branchSummary']
  changeScope: SourceControlChangeScope
  collapsedSections: Set<string>
  collapsedTreeDirs: Set<string>
  commitScopeFiles: SourceControlCommitScopeFiles | null
  compareBaseRef: string | null
  entries: SourceControlWorktreeContext['entries']
  filterQuery: string
  headOid: string | null | undefined
  isBranchVisible: boolean
  isFolder: boolean
  isGitHistoryNeeded: boolean
  isMac: boolean
  refreshActiveGitStatusAfterMutation: SourceControlStatusRefresh['refreshActiveGitStatusAfterMutation']
  remoteActionError: SourceControlActionError | null
  repositoryHuge: SourceControlWorktreeContext['repositoryHuge']
  rightSidebarTab: SourceControlWorktreeContext['rightSidebarTab']
  sourceControlGroupOrder: SourceControlPanelViewState['sourceControlGroupOrder']
  sourceControlRef: SourceControlPanelViewState['sourceControlRef']
  sourceControlViewMode: SourceControlPanelViewState['sourceControlViewMode']
  worktreeMap: SourceControlWorktreeContext['worktreeMap']
  worktreePath: string | null
}) {
  const { expandedSubmoduleKeys, submoduleStatusByKey, toggleSubmodule } =
    useSourceControlSubmoduleStatus({
      activeWorktreeId,
      worktreePath,
      activeRepoTarget,
      entries
    })
  const hideTestFiles = useAppStoreKey(
    'settings',
    (settings) => settings?.sourceControlHideTestFiles === true
  )
  const activeOpenFileSignature = useActiveOpenFileSignature(activeWorktreeId, branchSummary)
  const {
    grouped,
    fileFilterState,
    normalizedFilter,
    isGitHistoryVisible,
    displaySections,
    unfilteredDisplaySectionsById,
    filteredBranchEntries,
    hiddenBranchTestCount,
    scopedBranchEntries,
    visibleTreeRowsBySection,
    visibleListRowsBySection,
    visibleBranchTreeRows,
    visibleSelectionEntries
  } = useSourceControlFileProjection({
    entries,
    branchEntries,
    changeScopeKind: changeScope.kind,
    commitScopeEntries:
      changeScope.kind === 'commit' &&
      commitScopeFiles?.status === 'ready' &&
      commitScopeFiles.commitId === changeScope.commit.id
        ? commitScopeFiles.entries
        : null,
    filterQuery,
    hideTestFiles,
    keepVisiblePath: hideTestFiles ? getActiveOpenFilePath(activeOpenFileSignature) : null,
    sourceControlGroupOrder,
    activeWorktreeId,
    worktreePath,
    isFolder,
    collapsedTreeDirs,
    expandedSubmoduleKeys,
    submoduleStatusByKey,
    sourceControlViewMode,
    collapsedSections
  })
  // Only what the current scope lists: commit view shows no uncommitted entries, uncommitted scope no branch ones.
  const hasTestFiles = useMemo(
    () =>
      (changeScope.kind !== 'commit' && entries.some((entry) => isHideableTestPath(entry.path))) ||
      scopedBranchEntries.some((entry) => isHideableTestPath(entry.path)),
    [changeScope.kind, entries, scopedBranchEntries]
  )
  const { gitHistoryContextKey, gitHistoryState, refreshGitHistory, refreshGitHistoryRef } =
    useSourceControlGitHistory({
      activeRepoTarget,
      activeWorktreeId,
      worktreePath,
      branchName,
      compareBaseRef,
      // Unknown while compare loads; null when it settled without a base OID.
      compareBaseOid: !compareBaseRef
        ? null
        : !branchSummary || branchSummary.status === 'loading'
          ? undefined
          : (branchSummary.baseOid ?? null),
      headOid,
      isFolder,
      isBranchVisible,
      isGitHistoryNeeded,
      isGitHistoryVisible,
      worktreeMap
    })

  const visibleBranchRowKeys = useMemo(() => {
    if (collapsedSections.has('branch') || changeScope.kind === 'commit') {
      return []
    }
    return sourceControlViewMode === 'tree'
      ? visibleBranchTreeRows.filter((node) => node.type === 'file').map((node) => node.key)
      : filteredBranchEntries.map((entry) => `branch::${entry.path}`)
  }, [
    changeScope.kind,
    collapsedSections,
    sourceControlViewMode,
    visibleBranchTreeRows,
    filteredBranchEntries
  ])

  // Modifier-click opens a right split to preserve the current pane.
  const { resolveSplitTargetGroupId, activeOpenRowKeys, handleOpenDiff, openCommittedDiff } =
    useSourceControlRowOpening({
      isMac,
      activeWorktreeId,
      worktreePath,
      visibleSelectionEntries,
      visibleBranchRowKeys,
      branchSummary,
      activeOpenFileSignature
    })

  const shouldOpenAsSplit = useCallback(
    (event: SourceControlRowOpenEvent) => isSourceControlSplitOpenModifier(event, isMac),
    [isMac]
  )
  const { selectedKeys, handleSelect, handleContextMenu, clearSelection } =
    useSourceControlSelection({
      flatEntries: visibleSelectionEntries,
      onOpenDiff: handleOpenDiff,
      shouldOpenAsSplit,
      containerRef: sourceControlRef
    })

  useEffect(() => {
    clearSelection()
  }, [sourceControlViewMode, clearSelection])

  // A scope can hide selected rows; bulk actions must never act on rows the user cannot see.
  const scopeKey = changeScopeKey(changeScope)
  useEffect(() => {
    clearSelection()
  }, [scopeKey, clearSelection])

  useEffect(() => {
    clearSelection()
  }, [activeWorktreeId, rightSidebarTab, clearSelection])

  const flatEntriesByKey = useMemo(
    () => new Map(visibleSelectionEntries.map((entry) => [entry.key, entry])),
    [visibleSelectionEntries]
  )
  const {
    isExecutingBulk,
    setIsExecutingBulk,
    bulkStagePaths,
    bulkUnstagePaths,
    selectedKeySet,
    handleBulkStage,
    handleBulkUnstage,
    handleStageAllPaths,
    handleStageSectionPaths,
    handleUnstagePaths,
    handleStageAllPrimary,
    handleStageWorktreeChanges
  } = useSourceControlBulkActions({
    selectedKeys,
    flatEntriesByKey,
    activeRepoTarget,
    activeWorktreeId,
    worktreePath,
    grouped,
    isStatusTruncated: repositoryHuge !== undefined,
    clearSelection,
    refreshActiveGitStatusAfterMutation
  })
  const unresolvedConflicts = useMemo(
    () => entries.filter((entry) => entry.conflictStatus === 'unresolved' && entry.conflictKind),
    [entries]
  )
  const unresolvedConflictReviewEntries = useMemo(
    () =>
      unresolvedConflicts.map((entry) => ({
        path: entry.path,
        conflictKind: entry.conflictKind!
      })),
    [unresolvedConflicts]
  )
  const pushRecovery = useMemo(
    () =>
      deriveSourceControlPushRecovery({
        actionError: remoteActionError,
        currentBranchName: branchName || null,
        currentSequence: activeRemoteActionSequence
      }),
    [activeRemoteActionSequence, branchName, remoteActionError]
  )

  return {
    activeOpenRowKeys,
    bulkStagePaths,
    bulkUnstagePaths,
    clearSelection,
    displaySections,
    expandedSubmoduleKeys,
    fileFilterState,
    filteredBranchEntries,
    hiddenBranchTestCount,
    hasTestFiles,
    flatEntriesByKey,
    gitHistoryContextKey,
    gitHistoryState,
    grouped,
    handleBulkStage,
    handleBulkUnstage,
    handleContextMenu,
    handleOpenDiff,
    handleSelect,
    handleStageAllPaths,
    handleStageAllPrimary,
    handleStageSectionPaths,
    handleStageWorktreeChanges,
    handleUnstagePaths,
    isExecutingBulk,
    isGitHistoryVisible,
    normalizedFilter,
    openCommittedDiff,
    pushRecovery,
    refreshGitHistory,
    refreshGitHistoryRef,
    resolveSplitTargetGroupId,
    selectedKeySet,
    selectedKeys,
    setIsExecutingBulk,
    submoduleStatusByKey,
    toggleSubmodule,
    unfilteredDisplaySectionsById,
    unresolvedConflictReviewEntries,
    unresolvedConflicts,
    visibleBranchTreeRows,
    visibleListRowsBySection,
    visibleSelectionEntries,
    visibleTreeRowsBySection
  }
}

export type SourceControlFileListing = ReturnType<typeof useSourceControlFileListing>
