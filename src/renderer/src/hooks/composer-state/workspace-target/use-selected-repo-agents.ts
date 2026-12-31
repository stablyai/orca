import { useEffect, useMemo } from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'

/** Agents installed on the selected repo's host; null until that host has answered. */
export function useSelectedRepoAgents({
  connectionId,
  sshStatus,
  runtimeEnvironmentId,
  disabledTuiAgents
}: {
  connectionId: string | null
  sshStatus: SshConnectionStatus | null
  runtimeEnvironmentId: string | null
  disabledTuiAgents: TuiAgent[]
}): Set<TuiAgent> | null {
  // A server-owned connection id names the server's own SSH target, so that server is asked.
  const isSshHost = connectionId !== null && !runtimeEnvironmentId

  const detected = useAppStoreFields(
    ['remoteDetectedAgentIds', 'runtimeDetectedAgentIds', 'detectedAgentIds'],
    (s) => {
      if (isSshHost) {
        return s.remoteDetectedAgentIds[connectionId] ?? null
      }
      if (runtimeEnvironmentId) {
        return s.runtimeDetectedAgentIds[runtimeEnvironmentId] ?? null
      }
      return s.detectedAgentIds
    }
  )

  useEffect(() => {
    if (isSshHost) {
      if (sshStatus === 'connected') {
        void appStoreActions.ensureRemoteDetectedAgents(connectionId)
      }
    } else if (runtimeEnvironmentId) {
      void appStoreActions.ensureRuntimeDetectedAgents(runtimeEnvironmentId)
    } else {
      void appStoreActions.ensureDetectedAgents()
    }
  }, [
    connectionId,
    disabledTuiAgents, // a change re-asks a host that reported no agents
    isSshHost,
    runtimeEnvironmentId,
    sshStatus
  ])

  return useMemo(() => (detected ? new Set(detected) : null), [detected])
}
