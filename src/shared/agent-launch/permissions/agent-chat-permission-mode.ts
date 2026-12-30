import type { GlobalSettings } from '../../settings/global-settings-types'
import {
  hasTypedAgentPermission,
  type AgentPermissionSettings
} from './tui-agent-permission-choice'
import {
  resolveScopedAgentPermission,
  type AgentPermissionScopeOrigin,
  type AgentPermissionScopeTarget
} from './agent-permission-scopes'

import {
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from './agent-chat-permission-values'

export {
  AGENT_CHAT_PERMISSION_MODES,
  accessRank,
  isAgentChatPermissionChoice,
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from './agent-chat-permission-values'

/** Desktop/mobile resolve these lucide names through their own icon packages. */
export const AGENT_CHAT_PERMISSION_MODE_ICON_NAMES = {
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

/** Converts a resolved permission choice using any custom ACP agent's declared permission modes. */
export function newChatPermissionModeForAgentSettings(
  agent: string,
  setting: unknown,
  settings: Pick<NewChatPermissionSettings, 'customAcpAgents'> | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null
): AgentChatPermissionChoice | null {
  const custom = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  const effectiveModes = declaredModes ?? (custom ? configuredCustomAcpModes(custom) : null)
  return newChatPermissionMode(agent, setting, effectiveModes)
}

export type NewChatPermissionSettings = AgentPermissionSettings &
  Partial<Pick<GlobalSettings, 'nativeChatPermissionMode' | 'customAcpAgents'>>

/** The four-mode value shipped clients understand; delegation has no legacy representation. */
export function publishedLegacyChatPermissionMode(
  settings: NewChatPermissionSettings
): AgentChatPermissionMode {
  const choice = hasTypedAgentPermission(settings)
    ? settings.agentPermissionDefault
    : settings.nativeChatPermissionMode
  return isAgentChatPermissionMode(choice) ? choice : 'ask'
}

export type ResolvedNewChatPermission = {
  choice: AgentChatPermissionChoice
  /** The configured mode when this agent doesn't offer it and falls back to `ask`. */
  fellBackFrom: AgentChatPermissionMode | null
  /** Present when the effective permission came from a host project or folder override. */
  scopeOrigin?: AgentPermissionScopeOrigin
  /** Human-readable project name or matched folder path when `scopeOrigin` is set. */
  scopeLabel?: string
}

/** Resolves the agent's new-chat permission from host settings, keeping any mode it fell back from. */
export function resolveNewChatPermissionForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null,
  scope?: AgentPermissionScopeTarget | null
): ResolvedNewChatPermission | null {
  const custom = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  const effectiveModes = declaredModes ?? (custom ? configuredCustomAcpModes(custom) : null)
  return resolveConfiguredPermission(
    agent,
    settings,
    structuredAgentPermissionModes(agent, effectiveModes),
    scope
  )
}

function resolveConfiguredPermission(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined,
  support: AgentChatPermissionModeSupport | null,
  scope?: AgentPermissionScopeTarget | null
): ResolvedNewChatPermission | null {
  if (!support) {
    return null
  }
  const typed = hasTypedAgentPermission(settings)
  const scoped = typed ? resolveScopedAgentPermission(agent, settings, scope) : null
  const configured = scoped ? scoped.choice : settings?.nativeChatPermissionMode
  const choice = savedChatPermissionMode(support, configured)
  const fellBackFrom =
    isAgentChatPermissionMode(configured) && choice !== configured ? configured : null
  return {
    choice,
    fellBackFrom,
    ...(scoped?.scopeOrigin ? { scopeOrigin: scoped.scopeOrigin } : {}),
    ...(scoped?.scopeLabel ? { scopeLabel: scoped.scopeLabel } : {})
  }
}

/** New chats use the same permission as the agent's terminals. */
export function newChatPermissionModeForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null,
  scope?: AgentPermissionScopeTarget | null
): AgentChatPermissionChoice | null {
  return resolveNewChatPermissionForSettings(agent, settings, declaredModes, scope)?.choice ?? null
}

/** The mode to record for a chat: `picked`, else the Settings default. It keeps a Full access that a
 *  team blocks for now, which then runs as Ask. */
export function configuredChatPermissionMode(
  agent: string,
  picked: unknown,
  settings: NewChatPermissionSettings | null | undefined,
  declaredModes?: readonly AgentChatPermissionMode[] | null,
  scope?: AgentPermissionScopeTarget | null
): AgentChatPermissionChoice | null {
  const custom = settings?.customAcpAgents?.find((entry) => entry.id === agent)
  const effectiveModes = declaredModes ?? (custom ? configuredCustomAcpModes(custom) : null)
  const support =
    savableChatPermissionModes(agent) ??
    (effectiveModes && effectiveModes.length > 0 ? { modes: effectiveModes } : null)
  if (picked) {
    return support ? savedChatPermissionMode(support, picked) : null
  }
  return resolveConfiguredPermission(agent, settings, support, scope)?.choice ?? null
}
