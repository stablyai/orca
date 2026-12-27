import { useRef, useState } from 'react'
import type { WorkspaceSpaceGitStatus } from '../decisions/workspace-space-decision-details'
import { useAppStore } from '../../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
  const repos = useAppStoreKey('repos')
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
  const hostedReviewCache = useAppStoreKey('hostedReviewCache')
  const issueCache = useAppStoreKey('issueCache')
  const linearIssueCache = useAppStoreKey('linearIssueCache')
  const settings = useAppStoreKey('settings')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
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
    Map<string, WorkspaceSpaceGitStatus>
  >(() => new Map())
  const gitStatusScanGenerationRef = useRef<number | null>(analysis?.scannedAt ?? null)
  const gitStatusByWorktreeIdentityRef = useRef(gitStatusByWorktreeIdentity)
  const gitStatusRequests = useRef(
    new Map<
      string,
      {
        phase: 'pending' | 'ready' | 'failed' | 'missing-owner'
        checkout?: WorkspaceSpaceGitStatus['checkout']
      }
    >()
  )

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
    repos,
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
    hostedReviewCache,
    issueCache,
    linearIssueCache,
    settings,
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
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
    gitStatusRequests
  }
}
