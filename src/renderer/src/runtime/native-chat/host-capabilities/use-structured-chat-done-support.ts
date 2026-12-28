import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { AGENT_SESSION_SET_DONE_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useIsSharedBotHost } from '../../hosts/shared-bot-hosts/shared-bot-host-catalog'
import { structuredAgentSessionTargetForHost } from '../session-ownership/structured-agent-session-owner'

/** Whether the host keeps Done marks; one not asked yet counts, since a click asks it.
 *  On a shared agent's host only its owner sets Done. */
export function useStructuredChatDoneSupported(hostId: ExecutionHostId): boolean {
  const target = structuredAgentSessionTargetForHost(hostId)
  const isSharedHost = useIsSharedBotHost(hostId)
  const lacksDone = useRuntimeHostStatusSelector(
    target?.kind === 'environment' ? target.environmentId : null,
    (entry) => {
      const capabilities = lastVerifiedRuntimeStatus(entry)?.capabilities
      return capabilities
        ? !capabilities.includes(AGENT_SESSION_SET_DONE_RUNTIME_CAPABILITY)
        : false
    }
  )
  return target !== null && !lacksDone && !isSharedHost
}
