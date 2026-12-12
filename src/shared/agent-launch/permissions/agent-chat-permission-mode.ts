import type { GlobalSettings } from '../../settings/global-settings-types'
import { resolvedTuiAgentArgsBypassPermissions } from '../choices/tui-agent-launch-defaults'
import { YOLO_TUI_AGENT_ARGS } from './tui-agent-permissions'
import {
  hasTypedAgentPermission,
  resolveAgentPermission,
  type AgentPermissionSettings
} from './tui-agent-permission-choice'
import { isTuiAgent } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'

/** A chat's own permission choice. Saved in chat records and settings: never rename a value. */
export type AgentChatPermissionChoice = 'own' | AgentChatPermissionMode

export type AgentChatPermissionMode = 'ask' | 'accept-edits' | 'auto' | 'full-access'

export function isAgentChatPermissionChoice(value: unknown): value is AgentChatPermissionChoice {
  return value === 'own' || isAgentChatPermissionMode(value)
}

/** Picker order: least to most access. */
export const AGENT_CHAT_PERMISSION_MODES = [
  'ask',
  'accept-edits',
  'auto',
  'full-access'
] as const satisfies readonly AgentChatPermissionMode[]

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

export function isAgentChatPermissionMode(value: unknown): value is AgentChatPermissionMode {
  return AGENT_CHAT_PERMISSION_MODES.some((mode) => mode === value)
}

import { agentChatPermissionModes, savedChatPermissionMode } from './agent-chat-permission-support'
import { customAcpNewChatPermission, isCustomAcpAgentId } from '../custom-acp/custom-acp-agent'

export function newChatPermissionMode(
  agent: string,
  setting: unknown
): AgentChatPermissionChoice | null {
  const support = agentChatPermissionModes(agent)
  return support ? savedChatPermissionMode(support, setting) : null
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
}

/** Resolves the agent's new-chat permission from host settings, keeping any mode it fell back from. */
export function resolveNewChatPermissionForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined
): ResolvedNewChatPermission | null {
  // A custom agent has no terminal settings to follow; its own setting names the default.
  if (isCustomAcpAgentId(agent)) {
    return { choice: customAcpNewChatPermission(settings, agent), fellBackFrom: null }
  }
  const support = agentChatPermissionModes(agent)
  if (!support) {
    return null
  }
  const configured =
    isTuiAgent(agent) && hasTypedAgentPermission(settings)
      ? resolveAgentPermission(agent, settings).choice
      : settings?.nativeChatPermissionMode
  const choice = savedChatPermissionMode(support, configured)
  const fellBackFrom =
    isAgentChatPermissionMode(configured) && choice !== configured ? configured : null
  return { choice, fellBackFrom }
}

/** New chats use the same permission as the agent's terminals. */
export function newChatPermissionModeForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined
): AgentChatPermissionChoice | null {
  return resolveNewChatPermissionForSettings(agent, settings)?.choice ?? null
}

/** Pre-mode chats inherit argument bypass as Full access; agents without bypass use the new-chat setting. */
export function preModeChatGetsFullAccess(
  agent: TuiAgent,
  settings: AgentPermissionSettings &
    Partial<
      Pick<GlobalSettings, 'agentDefaultArgs' | 'terminalWindowsShell' | 'nativeChatPermissionMode'>
    >,
  platform: NodeJS.Platform
): boolean {
  return agent in YOLO_TUI_AGENT_ARGS
    ? resolvedTuiAgentArgsBypassPermissions(agent, settings, platform)
    : settings.nativeChatPermissionMode === 'full-access'
}
