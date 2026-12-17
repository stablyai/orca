import { useRef, useState } from 'react'
import type { GitStatusResult } from '../../../../../../shared/git/status/git-status-types'
import { useAppStore } from '../../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedRepoMap } from '../../../../store/repos/repository-catalog-index'
import { getIndexedWorktreeMap } from '../../../../store/slices/worktrees/listing/worktree-catalog-index'
import type {
  WorkspaceSpaceSortDirection,
  WorkspaceSpaceSortKey
} from './workspace-space-presentation'
import type { WorkspaceGitRefreshState } from './workspace-space-manager-state-types'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { appStoreActions } from '@/store/actions'

export function useWorkspaceSpaceManagerBindings() {
  const analysis = useAppStoreKey('workspaceSpaceAnalysis')
  const progress = useAppStoreKey('workspaceSpaceScanProgress')
  const scanError = useAppStoreKey('workspaceSpaceScanError')
  const isScanning = useAppStoreKey('workspaceSpaceScanning')
  const refreshWorkspaceSpace = appStoreActions.refreshWorkspaceSpace
  const cancelWorkspaceSpaceScan = appStoreActions.cancelWorkspaceSpaceScan
  const removeWorkspaceSpaceWorktrees = appStoreActions.removeWorkspaceSpaceWorktrees
  const removeWorktree = appStoreActions.removeWorktree
  const deleteStateByWorktreeId = useAppStoreKey('deleteStateByWorktreeId')
  const repoMap = useAppStoreKey('repos', (repos) => getIndexedRepoMap(repos))
  const repos = useAppStoreKey('repos')
  const worktreeMap = useAppStore((state) => getIndexedWorktreeMap(selectWorktreesByRepo(state)))
  const worktreesByRepo = useAppStore((state) => selectWorktreesByRepo(state))
  const tabsByWorktree = useAppStoreKey('tabsByWorktree')
  const ptyIdsByTabId = useAppStoreKey('ptyIdsByTabId')
  const agentStatusByPaneKey = useAppStoreKey('agentStatusByPaneKey')
  const migrationUnsupportedByPtyId = useAppStoreKey('migrationUnsupportedByPtyId')
  const runtimePaneTitlesByTabId = useAppStoreKey('runtimePaneTitlesByTabId')
  const agentStatusEpoch = useAppStoreKey('agentStatusEpoch')
  const openFiles = useAppStoreKey('openFiles')
  const editorDrafts = useAppStoreKey('editorDrafts')
  const browserTabsByWorktree = useAppStoreKey('browserTabsByWorktree')
  const gitStatusByWorktree = useAppStoreKey('gitStatusByWorktree')
  const remoteStatusesByWorktree = useAppStoreKey('remoteStatusesByWorktree')
  const hostedReviewCache = useAppStoreKey('hostedReviewCache')
  const issueCache = useAppStoreKey('issueCache')
  const linearIssueCache = useAppStoreKey('linearIssueCache')
  const settings = useAppStoreKey('settings')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const setGitStatus = appStoreActions.setGitStatus
  const updateWorktreeGitIdentity = appStoreActions.updateWorktreeGitIdentity
  const setUpstreamStatus = appStoreActions.setUpstreamStatus
  const fetchUpstreamStatus = appStoreActions.fetchUpstreamStatus
  const [query, setQuery] = useState('')
  const [onlyDeletable, setOnlyDeletable] = useState(false)
  const [sortKey, setSortKey] = useState<WorkspaceSpaceSortKey>('size')
  const [sortDirection, setSortDirection] = useState<WorkspaceSpaceSortDirection>('desc')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [inspectedWorktreeId, setInspectedWorktreeId] = useState<string | null>(null)
  const [treemapZoomWorktreeId, setTreemapZoomWorktreeId] = useState<string | null>(null)
  const [gitRefreshStateByWorktreeId, setGitRefreshStateByWorktreeId] = useState<
    Record<string, WorkspaceGitRefreshState>
  >({})
  const [gitStatusByWorktreeIdentity, setGitStatusByWorktreeIdentity] = useState<
    Map<string, GitStatusResult['entries']>
  >(() => new Map())
  const gitStatusScanGenerationRef = useRef<number | null>(analysis?.scannedAt ?? null)
  const gitStatusByWorktreeIdentityRef = useRef(gitStatusByWorktreeIdentity)
  const inFlightGitStatusRefreshes = useRef<Set<string>>(new Set())

  return {
    analysis,
    progress,
    scanError,
    isScanning,
    refreshWorkspaceSpace,
    cancelWorkspaceSpaceScan,
    removeWorkspaceSpaceWorktrees,
    removeWorktree,
    deleteStateByWorktreeId,
    repoMap,
    repos,
    worktreeMap,
    worktreesByRepo,
    tabsByWorktree,
    ptyIdsByTabId,
    agentStatusByPaneKey,
    migrationUnsupportedByPtyId,
    runtimePaneTitlesByTabId,
    agentStatusEpoch,
    openFiles,
    editorDrafts,
    browserTabsByWorktree,
    gitStatusByWorktree,
    remoteStatusesByWorktree,
    hostedReviewCache,
    issueCache,
    linearIssueCache,
    settings,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    setGitStatus,
    updateWorktreeGitIdentity,
    setUpstreamStatus,
    fetchUpstreamStatus,
    query,
    setQuery,
    onlyDeletable,
    setOnlyDeletable,
    sortKey,
    setSortKey,
    sortDirection,
    setSortDirection,
    selectedIds,
    setSelectedIds,
    inspectedWorktreeId,
    setInspectedWorktreeId,
    treemapZoomWorktreeId,
    setTreemapZoomWorktreeId,
    gitRefreshStateByWorktreeId,
    setGitRefreshStateByWorktreeId,
    gitStatusByWorktreeIdentity,
    setGitStatusByWorktreeIdentity,
    gitStatusScanGenerationRef,
    gitStatusByWorktreeIdentityRef,
    inFlightGitStatusRefreshes
  }
}
