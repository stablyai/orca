import { useCallback, useEffect, useRef } from 'react'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import {
  connectRepoSshConnection,
  getRepoSshConnection,
  selectRepoSshGateInput
} from '@/lib/workspace/catalog/repo-ssh-connection'
import { toastSshConnectFailure } from '@/ssh/ssh-connect-failure-toast'
import { isConnectingSshStatus } from '@/ssh/ssh-connection-recoverability'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

/** The Connect button: opens the SSH connection of the selected repo or project group. */
export function useSshConnectActions({
  repoId,
  executionHostId,
  connectionId,
  projectGroupConnectionId
}: {
  repoId: string
  executionHostId: ExecutionHostId | null
  connectionId: string | null
  projectGroupConnectionId: string | null
}) {
  // The repo and connection are read at the click; the host is the one this callback was made with.
  const selectedRef = useRef({ repoId, connectionId })
  useEffect(() => {
    selectedRef.current = { repoId, connectionId }
  }, [repoId, connectionId])

  const onConnectSelectedRepo = useCallback(async (): Promise<void> => {
    const targetId = selectedRef.current.connectionId
    if (!targetId) {
      return
    }
    const liveState = useAppStore.getState()
    const liveRepo = liveState.repos.find(
      (repo) =>
        repo.id === selectedRef.current.repoId &&
        getRepoExecutionHostId(repo) === executionHostId &&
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
  }, [executionHostId])

  const onConnectSelectedProjectGroup = useCallback(async (): Promise<void> => {
    if (!projectGroupConnectionId) {
      return
    }
    const liveStatus = useAppStore
      .getState()
      .sshConnectionStates.get(projectGroupConnectionId)?.status
    if (liveStatus === 'connected' || isConnectingSshStatus(liveStatus ?? null)) {
      return
    }
    try {
      await window.api.ssh.connect({ targetId: projectGroupConnectionId })
    } catch (error) {
      toastSshConnectFailure(
        projectGroupConnectionId,
        error,
        translate('auto.hooks.useComposerState.ba6cb77082', 'Failed to connect to project.')
      )
    }
  }, [projectGroupConnectionId])

  return {
    onConnectSelectedRepo,
    onConnectSelectedProjectGroup
  }
}
