import type { ComposerModel } from '../composer-model'

type HostRuntimeEffectsInput = Pick<
  ComposerModel,
  | 'commitHookCheckIfCurrent'
  | 'connectionId'
  | 'disabledTuiAgents'
  | 'ensureDetectedAgents'
  | 'ensureRemoteDetectedAgents'
  | 'ensureRuntimeDetectedAgents'
  | 'fallbackDefaultAgent'
  | 'folderTargetConnectionId'
  | 'isRemote'
  | 'loadHookCheckForRepo'
  | 'newWorkspaceDraft'
  | 'repoId'
  | 'repoIdRef'
  | 'runtimeEnvironmentId'
  | 'selectedRepoConnectionIdRef'
  | 'selectedRepoExecutionHostId'
  | 'selectedRepoHookContextKey'
  | 'selectedRepoSshStatus'
  | 'setTuiAgent'
  | 'settings'
  | 'tuiAgent'
>

import { useEffect, useCallback } from 'react'
import { toastSshConnectFailure } from '@/ssh/ssh-connect-failure-toast'
import {
  readWorkspaceSetupInspection,
  getComposerSetupInspectionCommit
} from '@/lib/workspace/creation/setup/workspace-setup-preparation'
import {
  filterEnabledTuiAgents,
  isTuiAgentEnabled
} from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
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

export function useHostRuntimeEffects(input: HostRuntimeEffectsInput) {
  const {
    commitHookCheckIfCurrent,
    connectionId,
    disabledTuiAgents,
    ensureDetectedAgents,
    ensureRemoteDetectedAgents,
    ensureRuntimeDetectedAgents,
    fallbackDefaultAgent,
    folderTargetConnectionId,
    isRemote,
    loadHookCheckForRepo,
    newWorkspaceDraft,
    repoId,
    repoIdRef,
    runtimeEnvironmentId,
    selectedRepoConnectionIdRef,
    selectedRepoExecutionHostId,
    selectedRepoHookContextKey,
    selectedRepoSshStatus,
    setTuiAgent,
    settings,
    tuiAgent
  } = input

  // Detect agents on the selected repo’s host when it changes; local inventory is store-deduplicated.
  useEffect(() => {
    if (isRemote && selectedRepoSshStatus !== 'connected') {
      return
    }
    let cancelled = false
    const detect = isRemote
      ? ensureRemoteDetectedAgents(connectionId!)
      : runtimeEnvironmentId
        ? ensureRuntimeDetectedAgents(runtimeEnvironmentId)
        : ensureDetectedAgents()
    void detect.then((ids) => {
      if (cancelled) {
        return
      }
      const enabledIds = filterEnabledTuiAgents(ids, disabledTuiAgents)
      if (!newWorkspaceDraft?.agent && !settings?.defaultTuiAgent && enabledIds.length > 0) {
        const firstInCatalogOrder = getAgentCatalog().find((a) => enabledIds.includes(a.id))
        if (firstInCatalogOrder) {
          setTuiAgent(firstInCatalogOrder.id)
        }
      } else if (!isTuiAgentEnabled(tuiAgent, disabledTuiAgents)) {
        const firstEnabledDetected = getAgentCatalog().find((a) => enabledIds.includes(a.id))
        setTuiAgent(firstEnabledDetected?.id ?? fallbackDefaultAgent)
      }
    })
    return () => {
      cancelled = true
    }
    // Why: deps narrowed to host identity (connectionId/runtimeEnvironmentId); detection is a best-effort PATH snapshot, so draft/settings are excluded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    connectionId,
    runtimeEnvironmentId,
    isRemote,
    selectedRepoSshStatus,
    disabledTuiAgents,
    setTuiAgent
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
