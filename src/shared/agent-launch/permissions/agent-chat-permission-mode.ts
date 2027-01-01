import type { GlobalSettings } from '../../settings/global-settings-types'
import {
  hasTypedAgentPermission,
  resolveAgentPermission,
  type AgentPermissionSettings
} from './tui-agent-permission-choice'
import { isTuiAgent } from '../catalog/tui-agent-config'

import {
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  isLegacyAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from './agent-chat-permission-values'

export {
  AGENT_CHAT_PERMISSION_MODES,
  LEGACY_AGENT_CHAT_PERMISSION_MODES,
  accessRank,
  isAgentChatPermissionChoice,
  isAgentChatPermissionMode,
  isLegacyAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from './agent-chat-permission-values'

/** Desktop/mobile resolve these lucide names through their own icon packages. */
export const AGENT_CHAT_PERMISSION_MODE_ICON_NAMES = {
  'dont-ask': 'ShieldBan',
  ask: 'Hand',
  'accept-edits': 'FilePenLine',
  auto: 'ShieldCheck',
  'full-access': 'ShieldAlert'
} as const satisfies Record<AgentChatPermissionMode, string>

export type AgentChatPermissionModeIconName =
  (typeof AGENT_CHAT_PERMISSION_MODE_ICON_NAMES)[AgentChatPermissionMode]

export { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from './agent-chat-permission-mode-option-id'

import {
  savableChatPermissionModes,
  savedChatPermissionMode,
  structuredAgentPermissionModes,
  type AgentChatPermissionModeSupport
} from './agent-chat-permission-support'

function configuredCustomAcpModes(custom: {
  permissionModes?: Partial<Record<AgentChatPermissionMode, string>>
  fullAccessArgs?: readonly string[]
}): AgentChatPermissionMode[] {
  if (custom.permissionModes) {
    return AGENT_CHAT_PERMISSION_MODES.filter((mode) => Boolean(custom.permissionModes?.[mode]))
  }
  return ['ask', 'full-access']
}

export function newChatPermissionMode(
  agent: string,
  setting: unknown,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionChoice | null {
  const support = structuredAgentPermissionModes(agent, declaredModes)
  return support ? savedChatPermissionMode(support, setting) : null
}

export type NewChatPermissionSettings = AgentPermissionSettings &
  Partial<Pick<GlobalSettings, 'nativeChatPermissionMode' | 'customAcpAgents'>>

/** Newer modes publish as Ask so older clients never grant more access than this host allows. */
export function publishedLegacyChatPermissionMode(
  settings: NewChatPermissionSettings
): AgentChatPermissionMode {
  const choice = hasTypedAgentPermission(settings)
    ? settings.agentPermissionDefault
    : settings.nativeChatPermissionMode
  return isLegacyAgentChatPermissionMode(choice) ? choice : 'ask'
}

export type ResolvedNewChatPermission = {
  choice: AgentChatPermissionChoice
  /** The configured mode when this agent doesn't offer it and falls back to `ask`. */
  fellBackFrom: AgentChatPermissionMode | null
}

/** Resolves the agent's new-chat permission from host settings, keeping any mode it fell back from. */
export function resolveNewChatPermissionForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): ResolvedNewChatPermission | null {
  const custom = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  const effectiveModes = declaredModes ?? (custom ? configuredCustomAcpModes(custom) : null)
  return resolveConfiguredPermission(
    agent,
    settings,
    structuredAgentPermissionModes(agent, effectiveModes)
  )
}

function resolveConfiguredPermission(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined,
  support: AgentChatPermissionModeSupport | null
): ResolvedNewChatPermission | null {
  if (!support) {
    return null
  }
  const configured = hasTypedAgentPermission(settings)
    ? isTuiAgent(agent)
      ? resolveAgentPermission(agent, settings).choice
      : settings?.agentPermissionDefault
    : settings?.nativeChatPermissionMode
  const choice = savedChatPermissionMode(support, configured)
  const fellBackFrom =
    isAgentChatPermissionMode(configured) && choice !== configured ? configured : null
  return { choice, fellBackFrom }
}

/** New chats use the same permission as the agent's terminals. */
export function newChatPermissionModeForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionChoice | null {
  return resolveNewChatPermissionForSettings(agent, settings, declaredModes)?.choice ?? null
}

/** The mode to record for a chat: `picked`, else the Settings default. It keeps a Full access that a
 *  team blocks for now, which then runs as Ask. */
export function configuredChatPermissionMode(
  agent: string,
  picked: unknown,
  settings: NewChatPermissionSettings | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionChoice | null {
  const custom = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  const effectiveModes = declaredModes ?? (custom ? configuredCustomAcpModes(custom) : null)
  const support =
    savableChatPermissionModes(agent) ??
    (effectiveModes && effectiveModes.length > 0 ? { modes: effectiveModes } : null)
  if (picked) {
    return support ? savedChatPermissionMode(support, picked) : null
  }
  return resolveConfiguredPermission(agent, settings, support)?.choice ?? null
}
