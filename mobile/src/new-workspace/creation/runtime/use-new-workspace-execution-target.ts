import { useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { translate } from '../../../i18n/mobile-i18n'
import { defineHostQuery, useHostQuery } from '../../../query/host-query'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  localAgentDetectionRead,
  remoteAgentDetectionRead,
  sshRepoConnectRun,
  sshRepoStateRead
} from '../mobile-workspace-source-operations'
import {
  deriveWorkspaceSshGate,
  type WorkspaceSshGate,
  type WorkspaceSshRecord
} from '../workspace-ssh-gate'

const workspaceDetectedAgentsQuery = defineHostQuery({
  family: 'agents.newWorkspace',
  staleTime: 0,
  refetchOnWindowFocus: false,
  retry: false,
  fetch: async (client, { repo }, { connectionId }: { connectionId: string | null }) => {
    const detected = connectionId
      ? remoteAgentDetectionRead.interpret(
          await remoteAgentDetectionRead.request(client, { connectionId })
        )
      : localAgentDetectionRead.interpret(
          await (repo
            ? localAgentDetectionRead.request(client, { repoId: repo })
            : localAgentDetectionRead.request(client))
        )
    if (!detected.accepted) {
      throw new Error('workspace_agent_detection_unavailable')
    }
    return detected.value
  }
})

export type WorkspaceAgentDetection = {
  ids: Set<string> | null
  failed: boolean
  /** The last check failed, including while Retry is still running. */
  unconfirmed: boolean
  retry: () => void
}

function fallbackSshState(
  targetId: string,
  status: WorkspaceSshRecord['status'],
  error: string | null
): WorkspaceSshRecord {
  return { targetId, status, error, reconnectAttempt: 0 }
}

export function useNewWorkspaceExecutionTarget(args: {
  client: RpcClient | null
  hostId: string | undefined
  executionHostId: ExecutionHostId
  connectionId: string | null
  visible: boolean
  repoId?: string | null
  /** Gate initial agent detection until repo auto-selection settles so it runs once with repoId. */
  ready?: boolean
}): {
  sshGate: WorkspaceSshGate
  agentDetection: WorkspaceAgentDetection
  connect: () => Promise<void>
} {
  const { client, hostId, executionHostId, connectionId, visible, repoId, ready = true } = args
  const [sshState, setSshState] = useState<WorkspaceSshRecord | null>(null)
  const [connectingTargetId, setConnectingTargetId] = useState<string | null>(null)
  const sshGate = deriveWorkspaceSshGate({
    connectionId,
    state: sshState,
    connecting: connectingTargetId === connectionId
  })
  const canDetect = !!hostId && !!client && ready && !sshGate.requiresConnection
  const detection = useHostQuery(
    workspaceDetectedAgentsQuery,
    { hostId: hostId ?? '', client },
    { exec: executionHostId, ...(repoId ? { repo: repoId } : {}) },
    { connectionId },
    { enabled: visible && canDetect }
  )
  // React Query retains the last successful answer when the same target's refresh fails.
  const detectedAgents = canDetect ? detection.data : undefined
  const detectedAgentIds = useMemo(
    () => (detectedAgents ? new Set(detectedAgents) : null),
    [detectedAgents]
  )

  useEffect(() => {
    if (!visible || !client || !connectionId) {
      return
    }
    let stale = false
    void sshRepoStateRead
      .request(client, { targetId: connectionId })
      .then((reply) => {
        if (stale) {
          return
        }
        const state = sshRepoStateRead.interpret(reply)
        setSshState(state ?? fallbackSshState(connectionId, 'disconnected', null))
      })
      .catch((error) => {
        if (!stale) {
          setSshState(
            fallbackSshState(
              connectionId,
              'error',
              error instanceof Error
                ? error.message
                : translate(
                    'newWorkspace.errors.sshStateReadFailed',
                    'Failed to read SSH connection state.'
                  )
            )
          )
        }
      })
    return () => {
      stale = true
    }
  }, [client, connectionId, visible])

  async function connect(): Promise<void> {
    if (!client || !connectionId) {
      return
    }
    setConnectingTargetId(connectionId)
    setSshState(fallbackSshState(connectionId, 'connecting', null))
    try {
      const reply = await sshRepoConnectRun.request(
        client,
        { targetId: connectionId },
        { timeoutMs: 120_000 }
      )
      const state = sshRepoConnectRun.interpret(reply)
      setSshState(state ?? fallbackSshState(connectionId, 'connected', null))
    } catch (error) {
      setSshState(
        fallbackSshState(
          connectionId,
          'error',
          error instanceof Error
            ? error.message
            : translate(
                'newWorkspace.errors.sshConnectFailed',
                'Failed to connect to SSH repository.'
              )
        )
      )
    } finally {
      setConnectingTargetId((current) => (current === connectionId ? null : current))
    }
  }

  return {
    sshGate,
    agentDetection: {
      ids: detectedAgentIds,
      failed: canDetect && detection.isError && !detection.isFetching,
      // Retry resets an answerless query to pending, so read the last outcome from its timestamps.
      unconfirmed: canDetect && detection.errorUpdatedAt > detection.dataUpdatedAt,
      retry: () => void detection.refetch()
    },
    connect
  }
}
