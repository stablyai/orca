import React, { useCallback, useMemo, useState } from 'react'

import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import { getWorktreeCardDetails } from '../../../../../../shared/worktree/row-display/card-properties'
import { workspacePortScanKeyForTarget } from '@/lib/workspace-ports/workspace-port-scan-requests'
import {
  getWorkspacePortsByWorktreeId,
  workspacePortTargetForWorktree
} from '@/lib/workspace-ports/workspace-port-groups'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useShallow } from '@/store/shallow'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import { selectWorkspaceStatusesForHost } from '@/store/workspaces/status/host-workspace-status-columns'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import {
  EMPTY_WORKSPACE_PORTS,
  shouldBeginWorktreeRename,
  type WorktreeCardProps
} from './worktree-card-model'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { useWorktreeCardHostStatus } from './use-worktree-card-host-status'

function selectWorktreeCardSettings(settings: GlobalSettings | null) {
  if (!settings) {
    return null
  }
  return {
    experimentalUnifiedSidebar: settings.experimentalUnifiedSidebar,
    hostSettingOverrides: settings.hostSettingOverrides,
    compactWorktreeCards: settings.compactWorktreeCards,
    worktreeCardDetailsRow: settings.worktreeCardDetailsRow,
    worktreeCardProjectBadge: settings.worktreeCardProjectBadge,
    worktreeCardProjectName: settings.worktreeCardProjectName,
    botsEnabled: settings.botsEnabled,
    promptCacheTtlMs: settings.promptCacheTtlMs
  }
}

export function useWorktreeCardFoundation({
  worktree,
  repo,
  compactLine = false,
  hideWorkspaceStatus = false,
  renameRowKey
}: Pick<
  WorktreeCardProps,
  'worktree' | 'repo' | 'compactLine' | 'hideWorkspaceStatus' | 'renameRowKey'
>) {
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
  } = appStoreActions
  const shouldBeginRename = useAppStoreKey('renamingWorktreeId', (id) =>
    shouldBeginWorktreeRename(id, worktree.id, renameRowKey)
  )
  const settings = useAppStoreKey('settings', useShallow(selectWorktreeCardSettings))
  const cardProps = useAppStoreKey('worktreeCardProperties')
  const agentActivityDisplayMode =
    useAppStoreKey('agentActivityDisplayMode') ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE
  const hasProjectGroups = useAppStoreKey('projectGroups', (groups) => groups.length > 0)
  const drawnCardStyle = useAppStoreFields(
    ['settings', 'worktreeCardsIntroChoice'],
    selectDrawnWorktreeCardStyle
  )
  // A one-line card is always the Minimal card, whichever style the workspace list draws.
  const newCardStyle = compactLine || drawnCardStyle !== 'classic'
  const newCardStyleV2 = compactLine || drawnCardStyle === 'v2'
  const compactWorktreeCards = settings?.compactWorktreeCards === true
  const cardDetails = useMemo(
    () => getWorktreeCardDetails(cardProps, { compactWorktreeCards, newCardStyle }),
    [cardProps, compactWorktreeCards, newCardStyle]
  )
  const { compactCards } = cardDetails
  const workspaceStatus = useAppStoreFieldsWhen(
    newCardStyle && !compactLine && !hideWorkspaceStatus && cardProps.includes('workspace-status'),
    ['workspaceStatuses', 'hostWorkspaceStatuses', 'removedRuntimeEnvironmentIds'],
    (state) => {
      const statuses = selectWorkspaceStatusesForHost(state, worktree)
      const id = getWorkspaceStatus(worktree, statuses)
      return statuses.find((status) => status.id === id) ?? null
    },
    null
  )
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
    compactCards,
    cardDetails,
    workspaceStatus,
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
