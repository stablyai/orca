import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { CloudDotState } from '@/lib/orca-cloud/orca-cloud-workspace-state'

import { DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE } from '../../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import { getWorktreeCardDetails } from '../../../../../../shared/worktree/row-display/card-properties'
import {
  isRuntimeOwnedSshTargetId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import { getWorkspacePortsByWorktreeId } from '@/lib/workspace-ports/workspace-port-groups'
import { vmWorkspacePortsAreStale } from '@/lib/workspace-ports/vm-workspace-stale-ports'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { hydrateRuntimeEnvironmentSshState } from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import {
  useAppStoreWithHostStatuses,
  useRuntimeHostDisconnected
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store'
import {
  selectRuntimeAwareSshStatus,
  selectRuntimeAwareSshTargetLabel,
  selectRuntimeAwareSshTargetRemoved
} from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import { EMPTY_WORKSPACE_PORTS, type WorktreeCardProps } from './worktree-card-model'
import { useIsCloudHostRow } from '@/lib/orca-cloud/cloud-host-rows'
import { useHostStateWord } from '../host/WorktreeCardHostMark'
import { getDeleteStateForWorktreeHost } from '../../workspace-actions/deletion/worktree-delete-state-host-match'
import { selectDrawsNewWorktreeCards } from '@/store/appearance/worktree-card-style'


/** Cloud lifecycle states that already explain an unreachable host (no "offline" beside them). */
const LIFECYCLE_HOST_STATES: ReadonlySet<CloudDotState> = new Set<CloudDotState>([
  'sleeping',
  'waking',
  'wakeFailed',
  'archived'
])

export function useWorktreeCardFoundation({
  worktree,
  repo,
  compactLine = false
}: Pick<WorktreeCardProps, 'worktree' | 'repo' | 'compactLine'>) {
  const openModal = useAppStore((s) => s.openModal)
  const openTaskPage = useAppStore((s) => s.openTaskPage)
  const openAutomationsPage = useAppStore((s) => s.openAutomationsPage)
  const setPendingAutomationRunNavigation = useAppStore((s) => s.setPendingAutomationRunNavigation)
  const updateWorktreeMeta = useAppStore((s) => s.updateWorktreeMeta)
  const setWorkspaceUnreadByUser = useAppStore((s) => s.setWorkspaceUnreadByUser)
  const deleteFolderWorkspace = useAppStore((s) => s.deleteFolderWorkspace)
  const setActiveWorktree = useAppStore((s) => s.setActiveWorktree)
  const renamingWorktreeId = useAppStore((s) => s.renamingWorktreeId)
  const setRenamingWorktreeId = useAppStore((s) => s.setRenamingWorktreeId)
  const fetchHostedReviewForBranch = useAppStore((s) => s.fetchHostedReviewForBranch)
  const settings = useAppStore((s) => s.settings)
  const fetchIssue = useAppStore((s) => s.fetchIssue)
  const fetchLinearIssue = useAppStore((s) => s.fetchLinearIssue)
  const cardProps = useAppStore((s) => s.worktreeCardProperties)
  const agentActivityDisplayMode =
    useAppStore((s) => s.agentActivityDisplayMode) ?? DEFAULT_AGENT_ACTIVITY_DISPLAY_MODE
  const projectGroups = useAppStore((s) => s.projectGroups)
  // A one-line card is always the Compact card, which only the default style has.
  const drawsNewCards = useAppStore(selectDrawsNewWorktreeCards)
  const newCardStyle = drawsNewCards && !compactLine
  const compactWorktreeCards = compactLine || settings?.compactWorktreeCards === true
  const cardDetails = useMemo(
    () => getWorktreeCardDetails(cardProps, { compactWorktreeCards, newCardStyle }),
    [cardProps, compactWorktreeCards, newCardStyle]
  )
  const { compactCards } = cardDetails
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

  const deleteState = useAppStore((s) => {
    return getDeleteStateForWorktreeHost(worktree, s.deleteStateByWorktreeId)
  })
  const conflictOperation = useAppStore((s) => s.gitConflictOperationByWorktree[worktree.id])
  const remoteBranchConflict = useAppStore((s) => s.remoteBranchConflictByWorktreeId[worktree.id])
  const workspacePorts = useAppStore((s) => {
    const scan = s.workspacePortScan?.result
    // A sleeping VM's ports died with it: none while asleep or waking, nor after the wake until a
    // newer scan finds them again.
    if (
      vmWorkspacePortsAreStale({
        runtime: s.ephemeralVmRuntimesByWorkspaceId?.[worktree.id],
        waking: Boolean(s.wakingEphemeralVmWorkspaceIds?.[worktree.id]),
        scannedAt: scan?.scannedAt
      })
    ) {
      return EMPTY_WORKSPACE_PORTS
    }
    return getWorkspacePortsByWorktreeId(scan).get(worktree.id) ?? EMPTY_WORKSPACE_PORTS
  })

  // Avoid per-card host-qualified scans; twins use direct SSH status for this status-only chip.
  const sshOwnerEnvironmentId = useAppStore((s) =>
    repo?.connectionId ? runtimeEnvironmentIdUnlessTwin(s, worktree.id) : null
  )
  const sshStatus = useAppStoreWithHostStatuses((s, statuses) => {
    // Why: runtime-owned SSH targets suppress their ssh:state-changed broadcasts, so don't show a false "disconnected" chip for them.
    if (!repo?.connectionId || isRuntimeOwnedSshTargetId(repo.connectionId)) {
      return null
    }
    return selectRuntimeAwareSshStatus(s, statuses, sshOwnerEnvironmentId, repo.connectionId)
  })
  useEffect(() => {
    if (sshOwnerEnvironmentId) {
      void hydrateRuntimeEnvironmentSshState(sshOwnerEnvironmentId).catch(() => {})
    }
  }, [sshOwnerEnvironmentId])
  const isSshDisconnected = sshStatus != null && sshStatus !== 'connected'
  // Require positive removal evidence; runtime-owned targets are absent from listTargets by design.
  const sshTargetRemoved = useAppStoreWithHostStatuses((s, statuses) =>
    repo?.connectionId && !isRuntimeOwnedSshTargetId(repo.connectionId)
      ? selectRuntimeAwareSshTargetRemoved(s, statuses, sshOwnerEnvironmentId, repo.connectionId)
      : false
  )

  const parsedRepoHost = parseExecutionHostId(repo?.executionHostId)
  const runtimeOwnerEnvironmentId =
    worktree.runtimeOwnerEnvironmentId ??
    (parsedRepoHost?.kind === 'runtime' ? parsedRepoHost.environmentId : null)
  const runtimeHostId = runtimeOwnerEnvironmentId
    ? toRuntimeExecutionHostId(runtimeOwnerEnvironmentId)
    : null
  const runtimeEnvironmentName = useAppStore((s) =>
    runtimeOwnerEnvironmentId
      ? (s.runtimeEnvironments.find((environment) => environment.id === runtimeOwnerEnvironmentId)
          ?.name ?? null)
      : null
  )
  const runtimeHostLabel = runtimeHostId
    ? (getHostDisplayLabelOverrides(settings).get(runtimeHostId) ?? runtimeEnvironmentName)
    : null
  // Missing runtime probe data means unknown, not disconnected.
  const runtimeDisconnected = useRuntimeHostDisconnected(runtimeOwnerEnvironmentId || null)
  // An Orca Cloud row (owned or paired) shows its cloud mark, not a host pill too.
  const isCloudHostRow = useIsCloudHostRow(worktree)
  // Line 2 stays for a state word ("Asleep ·") now that a cloud row has no host pill to hold it.
  const hostStateWord = useHostStateWord(worktree.id)
  const hasHostStateWord = hostStateWord !== null
  // A cloud row whose lifecycle already says why its host is unreachable (asleep, waking, a wake
  // that failed, archived) is not "offline": its paired server's reconnect attempts flip the
  // connection between disconnected and connecting, which re-dimmed the row and toggled the
  // offline slot on every attempt (n84 flicker).
  const lifecycleExplainsHost =
    isCloudHostRow &&
    (hostStateWord?.going === true ||
      (hostStateWord?.state != null && LIFECYCLE_HOST_STATES.has(hostStateWord.state)))
  const isRuntimeDisconnected = runtimeDisconnected && !lifecycleExplainsHost
  const [titleRenaming, setTitleRenaming] = useState(false)
  const [showRenameErrorDialog, setShowRenameErrorDialog] = useState(false)
  // Why: read the target label from its owning host's store instead of exposing HUB-private SSH metadata as client-local state.
  const sshTargetLabel = useAppStore((s) =>
    repo?.connectionId
      ? selectRuntimeAwareSshTargetLabel(s, sshOwnerEnvironmentId, repo.connectionId)
      : ''
  )

  return {
    openModal,
    openTaskPage,
    updateWorktreeMeta,
    setWorkspaceUnreadByUser,
    deleteFolderWorkspace,
    setActiveWorktree,
    renamingWorktreeId,
    setRenamingWorktreeId,
    fetchHostedReviewForBranch,
    settings,
    fetchIssue,
    fetchLinearIssue,
    cardProps,
    agentActivityDisplayMode,
    projectGroups,
    newCardStyle,
    compactCards,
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
    sshOwnerEnvironmentId,
    sshStatus,
    isSshDisconnected,
    sshTargetRemoved,
    parsedRepoHost,
    runtimeHostId,
    runtimeHostLabel,
    isRuntimeDisconnected,
    isCloudHostRow,
    hasHostStateWord,
    titleRenaming,
    setTitleRenaming,
    showRenameErrorDialog,
    setShowRenameErrorDialog,
    sshTargetLabel
  }
}
