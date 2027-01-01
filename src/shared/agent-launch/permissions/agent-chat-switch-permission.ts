import {
  type AgentChatPermissionModeSupport,
  chatAsksNoApprovals,
  savableChatPermissionModes,
  savedChatPermissionMode
} from './agent-chat-permission-support'
import {
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode,
  accessRank,
  isAgentChatPermissionChoice,
  isAgentChatPermissionMode
} from './agent-chat-permission-values'

export type ConfiguredChatPermission = { mode: string | null; agentOverride: boolean }

// Own can be unrestricted, so only Full access can inherit a target's Own override.
const PERMISSION_BREADTH = ['ask', 'accept-edits', 'auto', 'full-access', 'own']

// Own may allow anything, but only Full access explicitly bypasses every approval.
const COPY_SWITCH_ORDER: readonly AgentChatPermissionChoice[] = [
  'ask',
  'accept-edits',
  'auto',
  'own',
  'full-access'
]

export function copySwitchPermission(
  support: AgentChatPermissionModeSupport,
  ...choices: (string | null | undefined)[]
): AgentChatPermissionChoice | undefined {
  const modes = choices.flatMap((choice) =>
    choice == null ? [] : [savedChatPermissionMode(support, choice)]
  )
  return COPY_SWITCH_ORDER.find((mode) => modes.includes(mode))
}

/** Target overrides cap a switch; an all-agents default never replaces a chat's own choice. */
export function switchedChatPermissionMode(
  agent: string,
  pickedMode: string | undefined,
  current: { provider: string; permissionMode?: string; agentCopy?: string },
  configured: ConfiguredChatPermission | null | undefined,
  declaredModes: readonly AgentChatPermissionMode[] | undefined
): string | undefined {
  const support = savableChatPermissionModes(agent, declaredModes)
  if (!support) {
    return undefined
  }
  const noApprovals = chatAsksNoApprovals(current.provider)
  if (current.agentCopy && agent !== current.provider) {
    // Agents without approval modes forget whether this chat delegated or granted Full access.
    return copySwitchPermission(
      support,
      current.permissionMode ?? (noApprovals ? 'own' : 'ask'),
      noApprovals || configured?.agentOverride ? configured?.mode : undefined,
      pickedMode
    )
  }
  let bound = noApprovals ? (configured?.mode ?? undefined) : current.permissionMode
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
  return acceptsPick &&
    PERMISSION_BREADTH.indexOf(pickedMode) <= Math.max(PERMISSION_BREADTH.indexOf(bound ?? ''), 0)
    ? pickedMode
    : compatible
}
