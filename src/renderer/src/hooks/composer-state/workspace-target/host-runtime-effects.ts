import type { ComposerGroups } from '../composer-groups'
import { useEffect, useCallback } from 'react'
import { toastSshConnectFailure } from '@/ssh/ssh-connect-failure-toast'
import {
  readWorkspaceSetupInspection,
  getComposerSetupInspectionCommit
} from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isConnectingSshStatus } from '@/ssh/ssh-connection-recoverability'
import {
  connectRepoSshConnection,
  getRepoSshConnection,
  selectRepoSshGateInput
} from '@/lib/workspace/catalog/repo-ssh-connection'
import { translate } from '@/i18n/i18n'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function useHostRuntimeEffects(
  groups: Pick<
    ComposerGroups,
    | 'runtimeTargetSelection'
    | 'workspaceIdentityState'
    | 'asyncComposerState'
    | 'providerRuntimeSync'
  >
) {
  const {
    folderTargetConnectionId,
    repoId,
    repoIdRef,
    selectedRepoExecutionHostId,
    selectedRepoHookContextKey,
    selectedRepoSshStatus
  } = groups.runtimeTargetSelection
  const {
    connectionId,
    disabledTuiAgents,
    ensureDetectedAgents,
    ensureRemoteDetectedAgents,
    ensureRuntimeDetectedAgents,
    isRemote,
    runtimeEnvironmentId
  } = groups.workspaceIdentityState
  const { selectedRepoConnectionIdRef } = groups.asyncComposerState
  const { commitHookCheckIfCurrent, loadHookCheckForRepo } = groups.providerRuntimeSync

  // `disabledTuiAgents` is here to ask a host that reported no agents again.
  useEffect(() => {
    if (isRemote && selectedRepoSshStatus !== 'connected') {
      return
    }
    if (isRemote) {
      void ensureRemoteDetectedAgents(connectionId!)
    } else if (runtimeEnvironmentId) {
      void ensureRuntimeDetectedAgents(runtimeEnvironmentId)
    } else {
      void ensureDetectedAgents()
    }
  }, [
    connectionId,
    disabledTuiAgents,
    ensureDetectedAgents,
    ensureRemoteDetectedAgents,
    ensureRuntimeDetectedAgents,
    isRemote,
    runtimeEnvironmentId,
    selectedRepoSshStatus
  ])

  useEffect(() => {
    // Folder projects have setup scripts too; hosts without folder setup report none for them.
    if (!repoId || !selectedRepoHookContextKey) {
      return
    }

    let cancelled = false

    // Opening the composer is not a user act on the repo's WSL distro; Create checks again.
    void readWorkspaceSetupInspection(
      () => loadHookCheckForRepo(repoId, { background: true }),
      () => cancelled
    ).then((outcome) => {
      const commit = getComposerSetupInspectionCommit(outcome, 'background')
      if (commit && !cancelled) {
        commitHookCheckIfCurrent(selectedRepoHookContextKey, commit.hooks)
      }
    })

    return () => {
      cancelled = true
    }
  }, [
    commitHookCheckIfCurrent,
    loadHookCheckForRepo,
    repoId,
    selectedRepoHookContextKey,
    runtimeEnvironmentId
  ])

  const onConnectSelectedRepo = useCallback(async (): Promise<void> => {
    const targetId = selectedRepoConnectionIdRef.current
    if (!targetId) {
      return
    }
    const liveState = useAppStore.getState()
    const liveRepo = liveState.repos.find(
      (repo) =>
        repo.id === repoIdRef.current &&
        getRepoExecutionHostId(repo) === selectedRepoExecutionHostId &&
        getRepoSshConnection(repo)?.targetId === targetId
    )
    const connection = liveRepo ? getRepoSshConnection(liveRepo) : null
    if (!liveRepo || connection?.targetId !== targetId) {
      return
    }
    const liveStatus = selectRepoSshGateInput(
      {
        sshConnectionStates: liveState.sshConnectionStates,
        sshStateByEnvironment: liveState.sshStateByEnvironment
      },
      readRuntimeStatuses(),
      liveRepo
    ).status
    if (liveStatus === 'connected' || isConnectingSshStatus(liveStatus)) {
      return
    }

    try {
      await connectRepoSshConnection(connection)
    } catch (error) {
      toastSshConnectFailure(
        targetId,
        error,
        translate('auto.hooks.useComposerState.ba6cb77082', 'Failed to connect to project.'),
        connection.environmentId
      )
    }
  }, [repoIdRef, selectedRepoConnectionIdRef, selectedRepoExecutionHostId])

  const onConnectSelectedProjectGroup = useCallback(async (): Promise<void> => {
    if (!folderTargetConnectionId) {
      return
    }
    const liveStatus = useAppStore
      .getState()
      .sshConnectionStates.get(folderTargetConnectionId)?.status
    if (liveStatus === 'connected' || isConnectingSshStatus(liveStatus ?? null)) {
      return
    }
    try {
      await window.api.ssh.connect({ targetId: folderTargetConnectionId })
    } catch (error) {
      toastSshConnectFailure(
        folderTargetConnectionId,
        error,
        translate('auto.hooks.useComposerState.ba6cb77082', 'Failed to connect to project.')
      )
    }
  }, [folderTargetConnectionId])

  return {
    onConnectSelectedRepo,
    onConnectSelectedProjectGroup
  }
}
