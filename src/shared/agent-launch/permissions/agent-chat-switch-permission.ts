import { isTuiAgent } from '../catalog/tui-agent-config'
import {
  newChatPermissionModeForSettings,
  type NewChatPermissionSettings
} from './agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode
} from './agent-chat-permission-support'
import {
  accessRank,
  isAgentChatPermissionChoice,
  isAgentChatPermissionMode
} from './agent-chat-permission-values'
import { hasTypedAgentPermission, resolveAgentPermission } from './tui-agent-permission-choice'

export type ConfiguredChatPermission = { mode: string | null; agentOverride: boolean }

export function configuredChatPermissionForSettings(
  agent: string,
  settings: NewChatPermissionSettings
): ConfiguredChatPermission {
  return {
    mode: newChatPermissionModeForSettings(agent, settings),
    agentOverride:
      isTuiAgent(agent) &&
      hasTypedAgentPermission(settings) &&
      resolveAgentPermission(agent, settings).source === 'agent'
  }
}

// Own can be unrestricted, so only Full access can inherit a target's Own override.
const PERMISSION_BREADTH = ['ask', 'accept-edits', 'auto', 'full-access', 'own']

/** Target overrides cap a switch; an all-agents default never replaces a chat's own choice. */
export function switchedChatPermissionMode(
  agent: string,
  pickedMode: string | undefined,
  current: { provider: string; permissionMode?: string },
  configured?: ConfiguredChatPermission | null
): string | undefined {
  const support = agentChatPermissionModes(agent)
  if (!support) {
    return undefined
  }
  let bound = chatAsksNoApprovals(current.provider)
    ? (configured?.mode ?? undefined)
    : current.permissionMode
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
