import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { AGENT_LAUNCH_CODEX_PROFILE_CHAT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  agentPickerLaunchSurface,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'

/** Whether a Codex chat on this host can run with a profile: this build can, and a paired host
 *  must advertise it. No host id is this one; an SSH host has no chat of its own to ask. */
export function codexProfileChatOffered(executionHostId: string | undefined): boolean {
  if (executionHostId === undefined) {
    return true
  }
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind === 'runtime') {
    return (
      readCachedRuntimeEnvironmentCapability(
        host.environmentId,
        AGENT_LAUNCH_CODEX_PROFILE_CHAT_RUNTIME_CAPABILITY
      ) === true
    )
  }
  return host?.kind === 'local'
}

/** Where a picked draft opens: a terminal for a profile on a host without profile chats. */
export function codexProfileLaunchSurface<Surface extends AgentPickerSurface | undefined>(
  draft: AgentPickerDraft | undefined,
  requested: Surface,
  entry: Pick<AgentPickerEntry, 'draftTarget'> | undefined
): Surface | 'terminal' {
  const chatTakesProfile =
    draft?.agent !== 'codex' || codexProfileChatOffered(entry?.draftTarget?.executionHostId)
  return agentPickerLaunchSurface(draft, requested, chatTakesProfile)
}
