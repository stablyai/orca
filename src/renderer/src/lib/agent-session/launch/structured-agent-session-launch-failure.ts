// The failed start's refusal and host-composed authentication guidance.

import {
  readAgentSessionRefusalReference,
  type AgentSessionRefusalReference
} from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionConversationOwner } from '../../../../../shared/agent-session/failures/agent-session-refusal-details'
import {
  agentSessionRefusalFailure,
  readAgentSessionErrorRefusal,
  type AgentSessionWriteRefusal
} from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import {
  isWslHostChatOfferSettingUp,
  readWslHostChatOffer,
  wslHostChatOfferAction,
  wslHostChatOfferText
} from './structured-chat-wsl-host-offer'
import {
  StructuredAgentSessionCreateRefusalError,
  StructuredAgentSessionCreateSourceFailedError
} from './structured-agent-session-launch-errors'
import { isWslHostsSettingOn } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'

export type StructuredLaunchFailure = AgentSessionWriteRefusal & {
  /** Words that replace the refusal's generic cause: the host's sign-in guidance, or why this
   *  workspace can't run the chat. */
  causeText?: string
  /** The chat the refusal named as holding the conversation; null when it named none. */
  owner?: AgentSessionConversationOwner | null
  /** The host's word for why it can't run the chat here (`wsl`, `remote`), when it gave one. */
  hostReason?: string
}

/** A WSL distro added as a host runs chat itself, so point there once this desktop can add one. */
function wslHostChatAvailable(): boolean {
  const state = useAppStore.getState()
  // Serve-only hides Add WSL distro, so the hint would point at a missing button.
  return wslHostsAvailable() && isWslHostsSettingOn(state.settings) && state.wslHostsAcceptNewWork
}

/** Why a host said it can't run a chat in this workspace, and what to do instead. */
export function structuredChatUnavailableText(reason?: string): string {
  return reason === 'wsl'
    ? wslHostChatAvailable()
      ? translate(
          'components.native-chat.explicitChatWslAddHost',
          'Chat is not available in a WSL folder opened from Windows. Add the distro as a WSL host (Add a project → Add remote host → Add WSL distro) to chat there, or open the agent in a terminal.'
        )
      : translate(
          'components.native-chat.explicitChatWsl',
          'Chat is not available in WSL. Open the agent in a terminal instead.'
        )
    : reason === 'remote'
      ? translate(
          'components.native-chat.explicitChatSsh',
          'Chat is not available over SSH. Open the agent in a terminal instead.'
        )
      : reason === 'windows'
        ? translate(
            'components.native-chat.explicitChatWindows',
            "This agent's chat isn't available on Windows yet. Open it in a terminal instead."
          )
        : reason === 'codex-profile'
          ? translate(
              'components.native-chat.explicitChatCodexProfile',
              "This host didn't confirm that its chat can run a Codex profile, so Orca didn't start the chat. Open the profile in a terminal instead."
            )
          : reason === 'workspace-access'
            ? translate(
                'components.native-chat.explicitChatWorkspaceAccess',
                "Orca doesn't have permission to open this workspace folder. Check the folder's permissions and try again."
              )
            : translate(
                'components.native-chat.explicitChatUnavailable',
                'This workspace cannot run the chat. Check the agent installation or open it in a terminal.'
              )
}

/** A toast's words for a declined chat, with the WSL host path for this workspace when it has one. */
export function structuredChatUnavailableToast(
  reason: string | undefined,
  worktreeId: string | null | undefined
): { description: string; action?: { label: string; onClick: () => void } } {
  const offer = reason === 'wsl' ? readWslHostChatOffer(useAppStore.getState(), worktreeId) : null
  if (!offer) {
    return { description: structuredChatUnavailableText(reason) }
  }
  const { label, onClick } = wslHostChatOfferAction(
    offer,
    translate,
    isWslHostChatOfferSettingUp(offer.distro)
  )
  return { description: wslHostChatOfferText(), action: { label, onClick } }
}

/** The host's refusal behind a failed launch; undefined when the failure carried none. */
export function structuredLaunchFailure(error: unknown): StructuredLaunchFailure | undefined {
  if (error instanceof StructuredAgentSessionCreateSourceFailedError) {
    return {
      kind: 'refused',
      code: 'structured_agent_session_unsupported',
      causeText: error.causeText
    }
  }
  if (error instanceof StructuredAgentSessionCreateRefusalError) {
    if (error.hostReason) {
      return {
        kind: 'refused',
        code: 'structured_agent_session_unsupported',
        causeText: structuredChatUnavailableText(error.hostReason),
        hostReason: error.hostReason
      }
    }
    if (error.causeText) {
      return {
        kind: 'refused',
        code: 'structured_agent_session_unsupported',
        causeText: error.causeText
      }
    }
  }
  const refusal = launchRefusal(error)
  if (!refusal) {
    return undefined
  }
  // Kept here because the write failure drops the owner, which alone tells a chat from a terminal.
  const holds =
    refusal.code === 'agent_session_conflict' || refusal.code === 'agent_session_ownership_unknown'
  const failure = {
    ...agentSessionRefusalFailure(refusal),
    ...(holds ? { owner: refusal.details?.owner ?? null } : {})
  }
  const message = error instanceof Error ? error.message : undefined
  return failure.code === 'agent_session_operation_invalid' &&
    failure.details?.reason === 'notSignedIn' &&
    message &&
    message !== failure.code
    ? { ...failure, causeText: message }
    : failure
}

/** The chat a refused takeover names as already holding the conversation: the host's ownership
 *  index, which a write failure does not keep. */
export function structuredLaunchConversationOwner(
  error: unknown
): AgentSessionConversationOwner | undefined {
  const details = launchRefusal(error)?.details
  return details && 'owner' in details ? details.owner : undefined
}

function launchRefusal(error: unknown): AgentSessionRefusalReference | undefined {
  return error instanceof Error && 'refusal' in error
    ? readAgentSessionRefusalReference(error.refusal)
    : readAgentSessionErrorRefusal(error)
}
