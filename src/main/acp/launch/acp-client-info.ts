import type { Implementation } from '../generated/acp-protocol.generated'
import type { AcpSessionRuntimeOptions } from '../protocol/acp-session-runtime-options'
import type { AcpLaunchSpec } from './acp-launch-contract'
import type { AcpSharedProcessLaunch } from './acp-account-binding'
import type { AcpRelayedProcess } from '../process/acp-kept-agent'
import { providerRelayQuitting } from '../../provider-relay/provider-relay-attached-agents'
import { onProviderRelayQuit } from '../../provider-relay/provider-relay-pooled-chats'
import { withAcpUrlElicitation } from '../requests/acp-url-elicitation'
import { acpLaunchCapabilities } from './acp-launch-permission-modes'
import { isAgentFullAccessBlocked } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../../orca-profiles/cloud-auth/active-team-capabilities'

export const ORCA_ACP_CLIENT_INFO: Implementation = { name: 'orca', version: '1' }

/** The identity initialize sends to a spec's agent. */
export function acpClientInfo(
  spec: Pick<AcpLaunchSpec, 'clientInfo'>,
  fallback: Implementation = ORCA_ACP_CLIENT_INFO
): Implementation {
  return spec.clientInfo ?? fallback
}

/** Shared client identity and protocol error rules derived from an ACP launch spec. */
export function acpConnectionProtocolOptions(
  spec: Pick<AcpLaunchSpec, 'clientInfo' | 'dialect'>,
  fallback: Implementation = ORCA_ACP_CLIENT_INFO
): {
  clientInfo: Implementation
  nonAuthServerError?: AcpSessionRuntimeOptions['nonAuthServerError']
  closesSession?: true
} {
  return {
    clientInfo: acpClientInfo(spec, fallback),
    nonAuthServerError: spec.dialect.nonAuthServerError,
    ...(spec.dialect.closesSession ? { closesSession: true as const } : {})
  }
}

function onFullAccessBlocked(run: () => void): () => void {
  const unsubscribe = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess,
    (blocked) => {
      if (blocked) {
        run()
      }
    }
  )
  if (isAgentFullAccessBlocked()) {
    run()
  }
  return unsubscribe
}

/** How a chat's prompts wait, fail and end with its agent, beyond what every connection needs. */
export function acpChatProtocolOptions(
  launch: AcpSharedProcessLaunch & { spec: Pick<AcpLaunchSpec, 'dialect' | 'endSessionHost'> },
  relayed: AcpRelayedProcess | null,
  askPinned: boolean
): Pick<
  AcpSessionRuntimeOptions,
  | 'clientCapabilities'
  | 'promptBusy'
  | 'makeRoomForPrompt'
  | 'pauseOwnWork'
  | 'promptSignedOut'
  | 'sessionHandedOff'
  | 'beforeHandOff'
  | 'sessionHost'
  | 'endSessionHost'
  | 'askFromNow'
  | 'onFullAccessBlocked'
> {
  const { spec } = launch
  const { endSessionHost } = spec
  const { promptBusy, makeRoomForPrompt, pauseOwnWork, promptSignedOut, sessionHost } = spec.dialect
  const { askFromNow } = spec.dialect
  return {
    // Only a chat can show a URL request's card, so other connections never advertise it.
    clientCapabilities: withAcpUrlElicitation(acpLaunchCapabilities(spec.dialect, askPinned)),
    promptBusy,
    makeRoomForPrompt,
    pauseOwnWork,
    promptSignedOut,
    // A pinned session already asks Orca, whose answer reads the team rule each time.
    ...(askFromNow && !askPinned ? { askFromNow, onFullAccessBlocked } : {}),
    ...(endSessionHost
      ? {
          sessionHost,
          endSessionHost: (sessionId, host) => endSessionHost(launch, sessionId, host)
        }
      : {}),
    // At quit a relayed agent goes back to its daemon instead of ending.
    ...(relayed
      ? {
          sessionHandedOff: () => relayed.child.handedOff || providerRelayQuitting(),
          beforeHandOff: onProviderRelayQuit
        }
      : {})
  }
}
