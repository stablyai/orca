import {
  chatAsksNoApprovals,
  savableChatPermissionModes,
  savedChatPermissionMode
} from './agent-chat-permission-support'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode,
  accessRank,
  isAgentChatPermissionChoice,
  isAgentChatPermissionMode
} from './agent-chat-permission-values'

export type ConfiguredChatPermission = { mode: string | null; agentOverride: boolean }

// Own can be unrestricted, so only Full access can inherit a target's Own override.
const PERMISSION_BREADTH: readonly string[] = [...AGENT_CHAT_PERMISSION_MODES, 'own']
const ASK_BREADTH = PERMISSION_BREADTH.indexOf('ask')

/** Target overrides cap a switch; an all-agents default never replaces a chat's own choice. */
export function switchedChatPermissionMode(
  agent: string,
  pickedMode: string | undefined,
  current: { provider: string; permissionMode?: string },
  configured: ConfiguredChatPermission | null | undefined,
  declaredModes: readonly AgentChatPermissionMode[] | undefined
): string | undefined {
  const support = savableChatPermissionModes(agent, declaredModes)
  if (!support) {
    return undefined
  }
  let bound = chatAsksNoApprovals(current.provider)
    ? (configured?.mode ?? undefined)
    : (current.permissionMode ?? 'ask')
  if (agent !== current.provider && configured?.agentOverride) {
    const cap = configured.mode
    if (bound === 'own' || (bound === 'full-access' && cap === 'own')) {
      bound = cap ?? bound
    } else if (
      isAgentChatPermissionMode(cap) &&
      isAgentChatPermissionMode(bound) &&
      accessRank(cap) <= accessRank(savedChatPermissionMode(support, bound))
    ) {
      bound = cap
    }
  }
  const compatible = isAgentChatPermissionChoice(bound)
    ? savedChatPermissionMode(support, bound)
    : undefined
  const acceptsPick =
    isAgentChatPermissionChoice(pickedMode) &&
    (pickedMode === 'own' || support.modes.some((mode) => mode === pickedMode)) &&
    !(
      agent !== current.provider &&
      configured?.agentOverride &&
      configured.mode === 'own' &&
      pickedMode === 'full-access'
    )
  const boundBreadth = PERMISSION_BREADTH.indexOf(bound ?? '')
  const ceiling = boundBreadth === -1 ? ASK_BREADTH : boundBreadth
  return acceptsPick && PERMISSION_BREADTH.indexOf(pickedMode) <= ceiling ? pickedMode : compatible
}
