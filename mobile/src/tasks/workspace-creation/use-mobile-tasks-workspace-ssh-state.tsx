import { translate } from '../../i18n/mobile-i18n'
import type { WorkspaceSparseActionsModel } from './use-mobile-tasks-workspace-sparse-actions'
import { taskRepoClient } from '../repositories/task-repo-host-routing'
import { getDefaultSetupDecision } from '../../../../src/shared/workspace-setup/hooks/orca-hook-setup-config'
import { readRepoHooksSetupCommand } from '../../new-workspace/creation/setup-hook-trust'
import {
  pickWorkspaceAgent,
  resolveWorkspaceAgentSelection
} from '../../new-workspace/creation/workspace-agent-selection'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  RepoSummary,
  SetupDecision,
  SetupRunPolicy
} from '../mobile-tasks-provider-detail-types'
import {
  localAgentDetectionRead,
  remoteAgentDetectionRead,
  repoSetupHooksRead,
  sshRepoConnectRun,
  sshRepoStateRead
} from '../../new-workspace/creation/mobile-workspace-source-operations'
import {
  hiddenDuplicateOpenCodeId,
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../../../src/shared/agent-launch/picker/opencode-duplicate-picker'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { isMobileTuiAgentEnabled } from '../../agents/mobile-tui-agents'
import { readMobileOpenCodeDuplicateInstall } from '../../session/agent-launch/mobile-opencode-duplicate-install'

export function useMobileTasksWorkspaceSshState(model: WorkspaceSparseActionsModel) {
  const {
    client,
    runtimeTaskSettings,
    setWorkspaceAgent,
    setWorkspaceAgentOverridden,
    setWorkspaceDetectedAgentIds,
    setWorkspaceSshConnecting,
    setWorkspaceSshState,
    tasksSupported,
    workspaceAgent,
    workspaceAgentOverridden,
    workspaceCreateDraft,
    workspaceCreateRequiresSshConnection,
    workspaceCreateSshStatus,
    workspaceCreateTargetConnectionId,
    workspaceCreateTargetRepo,
    workspaceDetectedAgentIds,
    workspaceSshState,
    workspaceAgentOptions
  } = model
  const [openCodeDuplicate, setOpenCodeDuplicate] = useState<OpenCodeDuplicateInstall>(
    OPENCODE_INSTALL_NOT_DUPLICATE
  )
  const connectWorkspaceSshRepo = useCallback(async (): Promise<void> => {
    if (!client || !tasksSupported || !workspaceCreateTargetConnectionId) {
      return
    }
    setWorkspaceSshConnecting(true)
    setWorkspaceSshState({
      targetId: workspaceCreateTargetConnectionId,
      status: 'connecting',
      error: null,
      reconnectAttempt: 0
    })
    try {
      const reply = await sshRepoConnectRun.request(
        client,
        { targetId: workspaceCreateTargetConnectionId },
        { timeoutMs: 120_000 }
      )
      const state = sshRepoConnectRun.interpret(reply)
      setWorkspaceSshState(
        state ?? {
          targetId: workspaceCreateTargetConnectionId,
          status: 'connected',
          error: null,
          reconnectAttempt: 0
        }
      )
    } catch (err) {
      setWorkspaceSshState({
        targetId: workspaceCreateTargetConnectionId,
        status: 'error',
        error:
          err instanceof Error
            ? err.message
            : translate(
                'newWorkspace.errors.sshConnectFailed',
                'Failed to connect to SSH repository.'
              ),
        reconnectAttempt: 0
      })
    } finally {
      setWorkspaceSshConnecting(false)
    }
  }, [client, tasksSupported, workspaceCreateTargetConnectionId])

  const ensureWorkspaceSshReady = useCallback(
    async (repo: RepoSummary): Promise<void> => {
      if (!repo.connectionId || !client || !tasksSupported) {
        return
      }
      if (
        workspaceSshState?.targetId === repo.connectionId &&
        workspaceSshState.status === 'connected'
      ) {
        return
      }
      const reply = await sshRepoStateRead.request(client, { targetId: repo.connectionId })
      const state = sshRepoStateRead.interpret(reply) ?? null
      if (state) {
        setWorkspaceSshState(state)
      }
      if (state?.status !== 'connected') {
        throw new Error(
          translate(
            'newWorkspace.errors.connectBeforeCreate',
            'Connect {{repo}} before creating a workspace.',
            { repo: repo.displayName }
          )
        )
      }
    },
    [client, tasksSupported, workspaceSshState]
  )

  useEffect(() => {
    if (!tasksSupported || !workspaceCreateDraft || !client || !workspaceCreateTargetRepo) {
      setWorkspaceDetectedAgentIds(null)
      setOpenCodeDuplicate(OPENCODE_INSTALL_NOT_DUPLICATE)
      return
    }
    if (workspaceCreateTargetRepo.connectionId && workspaceCreateSshStatus !== 'connected') {
      // Do not cache empty remote-agent detection while SSH is disconnected; probes run on that host.
      setWorkspaceDetectedAgentIds(null)
      setOpenCodeDuplicate(OPENCODE_INSTALL_NOT_DUPLICATE)
      return
    }
    let stale = false
    setWorkspaceDetectedAgentIds(null)
    setOpenCodeDuplicate(OPENCODE_INSTALL_NOT_DUPLICATE)
    const repoClient = taskRepoClient(client, workspaceCreateTargetRepo)
    const detection = workspaceCreateTargetRepo.connectionId
      ? {
          operation: remoteAgentDetectionRead,
          reply: remoteAgentDetectionRead.request(repoClient, {
            connectionId: workspaceCreateTargetRepo.connectionId
          })
        }
      : {
          operation: localAgentDetectionRead,
          reply: localAgentDetectionRead.request(repoClient, {
            repoId: workspaceCreateTargetRepo.id
          })
        }
    void detection.reply
      .then((reply) => {
        if (stale) {
          return
        }
        const detected = detection.operation.interpret(reply)
        if (!detected.accepted) {
          setWorkspaceDetectedAgentIds(new Set())
          return
        }
        setWorkspaceDetectedAgentIds(new Set(detected.value))
        if (workspaceCreateTargetRepo.connectionId) {
          return
        }
        void readMobileOpenCodeDuplicateInstall(repoClient, detected.value, {
          repoId: workspaceCreateTargetRepo.id
        }).then((install) => {
          if (!stale) {
            setOpenCodeDuplicate(install)
          }
        })
      })
      .catch(() => {
        if (!stale) {
          setWorkspaceDetectedAgentIds(new Set())
        }
      })
    return () => {
      stale = true
    }
  }, [
    client,
    tasksSupported,
    workspaceCreateDraft,
    workspaceCreateSshStatus,
    workspaceCreateTargetRepo
  ])

  const workspaceAgentSelection = resolveWorkspaceAgentSelection({
    selectionActive: tasksSupported && workspaceCreateDraft !== null,
    settings: runtimeTaskSettings,
    detectedAgentIds: workspaceDetectedAgentIds,
    agent: workspaceAgent,
    overridden: workspaceAgentOverridden
  })
  if (
    workspaceAgentSelection.agent !== workspaceAgent ||
    workspaceAgentSelection.overridden !== workspaceAgentOverridden
  ) {
    // Why: the drawer can open before SSH/local detection settles. Resolve the
    // visible agent before commit so users do not see an unavailable override.
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setWorkspaceAgent(workspaceAgentSelection.agent)
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setWorkspaceAgentOverridden(workspaceAgentSelection.overridden)
  }

  const resolvedWorkspaceAgent = useMemo(
    () => workspaceAgent ?? pickWorkspaceAgent(runtimeTaskSettings, workspaceDetectedAgentIds),
    [runtimeTaskSettings, workspaceAgent, workspaceDetectedAgentIds]
  )
  const workspaceAgentDetectionPending =
    workspaceCreateDraft != null &&
    workspaceCreateTargetRepo != null &&
    !workspaceCreateRequiresSshConnection &&
    workspaceDetectedAgentIds === null

  const resolveCreateSetupDecision = useCallback(
    async (
      repo: RepoSummary,
      override?: Exclude<SetupDecision, 'inherit'>
    ): Promise<
      | { kind: 'decision'; decision: SetupDecision; runPolicy?: SetupRunPolicy }
      | { kind: 'prompt'; command: string; source: string | null | undefined }
    > => {
      if (!client || !tasksSupported) {
        return { kind: 'decision', decision: override ?? 'inherit' }
      }
      const reply = await repoSetupHooksRead.request(client, { repo: `id:${repo.id}` })
      const result = repoSetupHooksRead.interpret(reply)
      const setupCommand = readRepoHooksSetupCommand(result)
      const runPolicy = result.setupRunPolicy
      if (override) {
        return { kind: 'decision', decision: override, runPolicy }
      }
      if (!setupCommand) {
        return { kind: 'decision', decision: 'inherit', runPolicy }
      }
      const decision = getDefaultSetupDecision(true, result.setupRunPolicy ?? 'run-by-default')
      if (!decision) {
        return { kind: 'prompt', command: setupCommand, source: result.source }
      }
      return { kind: 'decision', decision }
    },
    [client, tasksSupported]
  )
  const preferredOpenCode =
    workspaceAgent && workspaceAgent !== 'blank'
      ? workspaceAgent
      : runtimeTaskSettings.defaultTuiAgent
  const hiddenOpenCode = hiddenDuplicateOpenCodeId(
    [...(workspaceDetectedAgentIds ?? [])].filter(
      (id) => isTuiAgent(id) && isMobileTuiAgentEnabled(id, runtimeTaskSettings.disabledTuiAgents)
    ),
    openCodeDuplicate,
    preferredOpenCode
  )
  return {
    ...model,
    connectWorkspaceSshRepo,
    ensureWorkspaceSshReady,
    workspaceAgentSelection,
    resolvedWorkspaceAgent,
    workspaceAgentDetectionPending,
    resolveCreateSetupDecision,
    workspaceAgentOptions: hiddenOpenCode
      ? workspaceAgentOptions.filter((option) => option.value !== hiddenOpenCode)
      : workspaceAgentOptions
  }
}

export type WorkspaceSshStateModel = ReturnType<typeof useMobileTasksWorkspaceSshState>
