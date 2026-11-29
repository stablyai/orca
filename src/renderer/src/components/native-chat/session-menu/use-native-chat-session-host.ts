import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { sessionMenuHost, type SessionMenuHost } from './native-chat-session-menu-hosts'

/** The chat's host, named for display. Routes by the chat's own host id, never the focused server. */
export function useNativeChatSessionHost(
  hostId: ExecutionHostId | null
): SessionMenuHost & { label: string } {
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const settings = useAppStore((s) => s.settings)
  return useMemo(() => {
    const host = sessionMenuHost(hostId, {
      runtimeEnvironments,
      sshTargetLabels,
      hostLabelOverrides: getHostDisplayLabelOverrides(settings)
    })
    return { ...host, label: host.label ?? translateLocalExecutionHostLabel() }
  }, [hostId, runtimeEnvironments, sshTargetLabels, settings])
}
