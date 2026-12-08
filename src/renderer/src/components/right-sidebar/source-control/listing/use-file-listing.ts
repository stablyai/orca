import { useCallback, useEffect, useMemo } from 'react'
import { deriveSourceControlPushRecovery } from '../sync/push-recovery'
import { isSourceControlSplitOpenModifier, type SourceControlRowOpenEvent } from './split-open'
import { useSourceControlSelection, type FlatEntry } from './use-selection'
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

function useSplitModifier(isMac: boolean) {
  return useCallback(
    (event: SourceControlRowOpenEvent) => isSourceControlSplitOpenModifier(event, isMac),
    [isMac]
  )
}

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
  const scopeCommitOid = changeScope.kind === 'commit' ? changeScope.commit.id : null
  const activeOpenFileSignature = useActiveOpenFileSignature(
    activeWorktreeId,
    branchSummary,
    scopeCommitOid
  )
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

  const flatEntriesByKey = useMemo(() => {
    const entries = new Map<string, FlatEntry>()
    for (const entry of visibleSelectionEntries) {
      entries.set(entry.key, entry)
    }
    return entries
  }, [visibleSelectionEntries])

  const visibleBranchPaths = useMemo(() => {
    const paths = new Set<string>()
    if (collapsedSections.has(scopeCommitOid ? 'commit' : 'branch')) {
      return paths
    }
    if (sourceControlViewMode === 'tree') {
      for (const node of visibleBranchTreeRows) {
        if (node.type === 'file') {
          paths.add(node.entry.path)
        }
      }
    } else {
      for (const entry of filteredBranchEntries) {
        paths.add(entry.path)
      }
    }
    return paths
  }, [
    scopeCommitOid,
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
      flatEntriesByKey,
      visibleBranchPaths,
      branchSummary,
      activeOpenFileSignature
    })

  const shouldOpenAsSplit = useSplitModifier(isMac)
  const { selectedKeys, handleSelect, handleContextMenu, clearSelection } =
    useSourceControlSelection({
      flatEntries: visibleSelectionEntries,
      flatEntriesByKey,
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

  const {
    isExecutingBulk,
    isStaging,
    bulkOperation,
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
    isStaging,
    isGitHistoryVisible,
    normalizedFilter,
    openCommittedDiff,
    pushRecovery,
    refreshGitHistory,
    refreshGitHistoryRef,
    resolveSplitTargetGroupId,
    selectedKeySet,
    selectedKeys,
    bulkOperation,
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
