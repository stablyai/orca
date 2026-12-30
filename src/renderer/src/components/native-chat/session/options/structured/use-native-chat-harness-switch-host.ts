import { useMemo } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
} from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY } from '../../../../../../../shared/bot-runtime-capabilities'
import type { NativeChatHarnessSwitchUnavailable } from './use-harness-switch-availability'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type {
  NativeChatHarnessSwitchUnavailable,
  NativeChatHarnessSwitchUnavailableReason
} from './use-harness-switch-availability'

/** Whether this chat's host lets its agent change, and how: by a staged pick or `bots.chat.setAgent`. */
export function useNativeChatHarnessSwitchHost(
  target: RuntimeClientTarget,
  allowProviderSwitch: boolean | undefined
): {
  switchAllowed: boolean
  supported: boolean
  stagedTargetSupported: boolean
  unavailable: NativeChatHarnessSwitchUnavailable | undefined
  /** The host takes `bots.chat.setAgent`, so an idle bot chat may switch at once. */
  botSwitchSupported: boolean
} {
  // Pass requireCurrentContact=true so closed remote chats read existing host status with 0 probes.
  const remoteTarget = target.kind === 'local' ? null : target
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    remoteTarget,
    AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
    true
  )
  const stagedTargetCapability = useStructuredAgentSessionHostCapabilityState(
    remoteTarget,
    AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
    true
  )
  // A bot chat switches before the release on a paired host that takes bots.chat.setAgent.
  const botSwitchCapability = useStructuredAgentSessionHostCapabilityState(
    allowProviderSwitch ? remoteTarget : null,
    BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY,
    true
  )
  const released = isAgentSessionProviderSwitchReleased()
  const switchAllowed = Boolean(allowProviderSwitch) || released
  const botRemoteSupported = Boolean(allowProviderSwitch) && botSwitchCapability === 'supported'
  const remoteSupported = remoteCapability === 'supported' || botRemoteSupported
  const supported = target.kind === 'local' || remoteSupported
  const stagedTargetSupported =
    supported &&
    (target.kind === 'local' || stagedTargetCapability === 'supported' || botRemoteSupported)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const probed = released ? remoteCapability : botSwitchCapability
  const unavailable = useMemo<NativeChatHarnessSwitchUnavailable | undefined>(() => {
    if (!switchAllowed || environmentId === null || remoteSupported) {
      return undefined
    }
    return {
      environmentId,
      reason: probed === 'unknown' ? 'host-unreachable' : 'host-unsupported'
    }
  }, [switchAllowed, environmentId, remoteSupported, probed])
  return {
    switchAllowed,
    supported,
    stagedTargetSupported,
    unavailable,
    botSwitchSupported: target.kind === 'local' || botSwitchCapability === 'supported'
  }
}
