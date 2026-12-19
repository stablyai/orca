import React, { useCallback, useMemo, useState } from 'react'

import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import { getWorktreeCardDetails } from '../../../../../../shared/worktree/row-display/card-properties'
import { workspacePortScanKeyForTarget } from '@/lib/workspace-ports/workspace-port-scan-requests'
import {
  getWorkspacePortsByWorktreeId,
  workspacePortTargetForWorktree
} from '@/lib/workspace-ports/workspace-port-groups'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  EMPTY_WORKSPACE_PORTS,
  shouldBeginWorktreeRename,
  type WorktreeCardProps
} from './worktree-card-model'
import { getDeleteStateForWorktreeHost } from '../../workspace-actions/deletion/worktree-delete-state-host-match'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { useWorktreeCardHostStatus } from './use-worktree-card-host-status'

// Non-hook helper so React Compiler does not treat `useAppStore.getState()` as a bare hook reference.
const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

export function useWorktreeCardFoundation({
  worktree,
  repo,
  compactLine = false,
  renameRowKey
}: Pick<WorktreeCardProps, 'worktree' | 'repo' | 'compactLine'> & { renameRowKey?: string }) {
  // Static store actions never trigger re-renders; read once without registering 12 per-card subscriptions.
  const {
    openModal,
    openTaskPage,
    openAutomationsPage,
    setPendingAutomationRunNavigation,
    updateWorktreeMeta,
    setWorkspaceUnreadByUser,
    deleteFolderWorkspace,
    setActiveWorktree,
    setRenamingWorktreeId,
    fetchHostedReviewForBranch,
    fetchIssue,
    fetchLinearIssue
  } = getAppStoreState()
  const shouldBeginRename = useAppStoreKey('renamingWorktreeId', (id) =>
    shouldBeginWorktreeRename(id, worktree.id, renameRowKey)
  )
  const settings = useAppStoreKey('settings')
  const cardProps = useAppStoreKey('worktreeCardProperties')
  const agentActivityDisplayMode =
    useAppStoreKey('agentActivityDisplayMode') ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE
  const hasProjectGroups = useAppStoreKey('projectGroups', (groups) => groups.length > 0)
  // A one-line card is always the Compact card, which only the default style has.
  const worktreeCardsIntroChoice = useAppStoreKey('worktreeCardsIntroChoice')
  const drawnCardStyle = selectDrawnWorktreeCardStyle({ settings, worktreeCardsIntroChoice })
  const newCardStyle = drawnCardStyle !== 'classic' && !compactLine
  const newCardStyleV2 = drawnCardStyle === 'v2' && !compactLine
  // A compact line keeps its own layout but takes the Minimal card's borderless active paint.
  const v2ActivePaint = drawnCardStyle === 'v2' && compactLine
  const compactWorktreeCards = compactLine || settings?.compactWorktreeCards === true
  const cardDetails = useMemo(
    () => getWorktreeCardDetails(cardProps, { compactWorktreeCards, newCardStyle }),
    [cardProps, compactWorktreeCards, newCardStyle]
  )
  const { compactCards } = cardDetails
  const compactCardHover = settings?.compactWorktreeCardHover !== false
  const handleEditIssue = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      openModal('edit-meta', {
        worktreeId: worktree.id,
        // Qualify the owner because the same workspace ID may exist on multiple hosts.
        repoId: worktree.repoId,
        executionHostId: worktree.hostId,
        currentDisplayName: worktree.displayName,
        currentIssue: worktree.linkedIssue,
        currentPR: worktree.linkedPR,
        currentComment: worktree.comment,
        focus: 'issue'
      })
    },
    [worktree, openModal]
  )

  const handleManageLinks = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation()
      openModal('edit-meta', {
        worktreeId: worktree.id,
        repoId: worktree.repoId,
        executionHostId: worktree.hostId,
        currentDisplayName: worktree.displayName,
        currentComment: worktree.comment,
        focus: 'links'
      })
    },
    [worktree, openModal]
  )

  const handleEditComment = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      openModal('edit-meta', {
        worktreeId: worktree.id,
        repoId: worktree.repoId,
        executionHostId: worktree.hostId,
        currentDisplayName: worktree.displayName,
        currentIssue: worktree.linkedIssue,
        currentPR: worktree.linkedPR,
        currentComment: worktree.comment,
        focus: 'comment'
      })
    },
    [worktree, openModal]
  )

  const handleOpenAutomation = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      const automationId = worktree.automationProvenance?.automationId
      if (!automationId) {
        return
      }
      const hostId = worktree.automationProvenance?.hostId ?? worktree.hostId
      setPendingAutomationRunNavigation({
        automationId,
        runId: null,
        ...(hostId ? { hostId } : {})
      })
      openAutomationsPage()
    },
    [
      openAutomationsPage,
      setPendingAutomationRunNavigation,
      worktree.automationProvenance?.automationId,
      worktree.automationProvenance?.hostId,
      worktree.hostId
    ]
  )

  const handleOpenAutomationRun = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      const provenance = worktree.automationProvenance
      if (!provenance) {
        return
      }
      const hostId = provenance.hostId ?? worktree.hostId
      setPendingAutomationRunNavigation({
        automationId: provenance.automationId,
        runId: provenance.automationRunId,
        ...(hostId ? { hostId } : {})
      })
      openAutomationsPage()
    },
    [
      openAutomationsPage,
      setPendingAutomationRunNavigation,
      worktree.automationProvenance,
      worktree.hostId
    ]
  )

  const deleteState = useAppStoreKey('deleteStateByWorktreeId', (map) =>
    getDeleteStateForWorktreeHost(worktree, map)
  )
  const conflictOperation = useAppStoreKey(
    'gitConflictOperationByWorktree',
    (map) => map[worktree.id]
  )
  const remoteBranchConflict = useAppStoreKey(
    'remoteBranchConflictByWorktreeId',
    (map) => map[worktree.id]
  )
  const workspacePortTarget = workspacePortTargetForWorktree(worktree, repo)
  const workspacePorts = useAppStoreKey('workspacePortScansByKey', (scans) => {
    const scan = workspacePortTarget && scans[workspacePortScanKeyForTarget(workspacePortTarget)]
    return getWorkspacePortsByWorktreeId(scan).get(worktree.id) ?? EMPTY_WORKSPACE_PORTS
  })

  const hostStatus = useWorktreeCardHostStatus({ worktree, repo, settings })
  const [titleRenaming, setTitleRenaming] = useState(false)

  return {
    openModal,
    openTaskPage,
    updateWorktreeMeta,
    setWorkspaceUnreadByUser,
    deleteFolderWorkspace,
    setActiveWorktree,
    shouldBeginRename,
    setRenamingWorktreeId,
    fetchHostedReviewForBranch,
    settings,
    fetchIssue,
    fetchLinearIssue,
    cardProps,
    agentActivityDisplayMode,
    hasProjectGroups,
    newCardStyle,
    newCardStyleV2,
    v2ActivePaint,
    compactCards,
    compactCardHover,
    cardDetails,
    handleEditIssue,
    handleManageLinks,
    handleEditComment,
    handleOpenAutomation,
    handleOpenAutomationRun,
    deleteState,
    conflictOperation,
    remoteBranchConflict,
    workspacePorts,
    workspacePortTarget,
    ...hostStatus,
    titleRenaming,
    setTitleRenaming
  }
}
