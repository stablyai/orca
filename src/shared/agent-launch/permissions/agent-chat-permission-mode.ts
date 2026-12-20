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

import {
  accessRank,
  isAgentChatPermissionChoice,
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
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode,
  type AgentChatPermissionModeSupport
} from './agent-chat-permission-support'

export function newChatPermissionMode(
  agent: string,
  setting: unknown
): AgentChatPermissionChoice | null {
  const support = agentChatPermissionModes(agent)
  return support ? savedChatPermissionMode(support, setting) : null
}

export type NewChatPermissionSettings = AgentPermissionSettings &
  Partial<Pick<GlobalSettings, 'nativeChatPermissionMode'>>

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

/** How the target agent's configured permission was decided: an explicit per-agent override in
 *  Settings, or a fallback default (bot pin, all-agents default, or legacy setting). */
export type ConfiguredChatPermission = {
  mode: AgentChatPermissionChoice
  /** True only when Settings gives this specific agent its own override (`agentPermissionOverrides[agent]`). */
  agentOverride: boolean
}

export function resolveConfiguredChatPermissionForSettings(
  agent: string,
  settings: NewChatPermissionSettings | null | undefined
): ConfiguredChatPermission | null {
  const support = agentChatPermissionModes(agent)
  if (!support) {
    return null
  }
  if (isTuiAgent(agent) && hasTypedAgentPermission(settings)) {
    const resolved = resolveAgentPermission(agent, settings)
    return {
      mode: savedChatPermissionMode(support, resolved.choice),
      agentOverride: resolved.source === 'agent'
    }
  }
  return {
    mode: savedChatPermissionMode(support, settings?.nativeChatPermissionMode),
    agentOverride: false
  }
}

function normalizeConfiguredChatPermission(
  support: AgentChatPermissionModeSupport,
  configured: ConfiguredChatPermission | string | null | undefined
): ConfiguredChatPermission | null {
  if (configured === null || configured === undefined) {
    return null
  }
  if (typeof configured === 'string') {
    return isAgentChatPermissionChoice(configured)
      ? { mode: savedChatPermissionMode(support, configured), agentOverride: false }
      : null
  }
  return {
    mode: savedChatPermissionMode(support, configured.mode),
    agentOverride: configured.agentOverride
  }
}

/** Permission mode a chat lands on when switching from `fromProvider` to `toAgent`.
 *  Mirrors cross-agent worker rules (#59514): explicit per-agent Settings overrides cap the
 *  target (never widening above the chat's mode), and leaving approval-less or `own` chats
 *  starts the target on its configured mode. */
export function resolveSwitchedChatPermissionMode(
  fromProvider: string,
  currentMode: string | undefined,
  toAgent: string,
  configured?: ConfiguredChatPermission | string | null
): AgentChatPermissionChoice | undefined {
  const support = agentChatPermissionModes(toAgent)
  if (!support) {
    return undefined
  }
  if (fromProvider === toAgent) {
    return isAgentChatPermissionChoice(currentMode)
      ? savedChatPermissionMode(support, currentMode)
      : undefined
  }
  const target = normalizeConfiguredChatPermission(support, configured)
  // An agent that asks no approvals has no mode to carry, so `toAgent` gets its configured default.
  if (chatAsksNoApprovals(fromProvider)) {
    return target?.mode
  }
  // Another agent's own settings say nothing about `toAgent`'s: take `toAgent`'s configured mode when known.
  if (currentMode === 'own') {
    return target ? target.mode : 'own'
  }
  const chatMode = isAgentChatPermissionChoice(currentMode)
    ? savedChatPermissionMode(support, currentMode)
    : undefined
  if (!target?.agentOverride) {
    return chatMode
  }
  if (target.mode === 'own') {
    // Only under Full access is the agent's own config surely within the chat's mode (#59514).
    return currentMode === 'full-access' ? 'own' : chatMode
  }
  if (!chatMode || chatMode === 'own') {
    return chatMode
  }
  return accessRank(target.mode) < accessRank(chatMode) ? target.mode : chatMode
}

// 'own' defers to the agent's own configuration, which can be unrestricted.
const SWITCH_PERMISSION_BREADTH: readonly string[] = [
  'ask',
  'accept-edits',
  'auto',
  'full-access',
  'own'
]

function switchPermissionBreadth(mode: string | undefined): number {
  return SWITCH_PERMISSION_BREADTH.indexOf(mode ?? '')
}

/** True when `mode` grants strictly less autonomy than `other` under switch-cap ordering. */
export function isPermissionModeNarrowerThan(
  mode: string | undefined,
  other: string | undefined
): boolean {
  const left = switchPermissionBreadth(mode)
  const right = switchPermissionBreadth(other)
  return left >= 0 && right >= 0 && left < right
}

/** Resolves the permission mode for a queued switch pick without widening past the chat or override cap. */
export function resolveQueuedSwitchedChatPermissionMode(
  fromProvider: string,
  currentMode: string | undefined,
  toAgent: string,
  pickedMode: string | undefined,
  configured?: ConfiguredChatPermission | string | null
): { mode: AgentChatPermissionChoice | undefined; assignedByHost: boolean } {
  const support = agentChatPermissionModes(toAgent)
  if (!support) {
    return { mode: undefined, assignedByHost: true }
  }
  const switchedMode = resolveSwitchedChatPermissionMode(
    fromProvider,
    currentMode,
    toAgent,
    configured
  )
  const acceptedPick =
    isAgentChatPermissionChoice(pickedMode) &&
    (pickedMode === 'own' || support.modes.some((candidate) => candidate === pickedMode))
      ? pickedMode
      : undefined
  if (!acceptedPick) {
    return { mode: switchedMode, assignedByHost: true }
  }
  if (acceptedPick === switchedMode) {
    return { mode: switchedMode, assignedByHost: false }
  }
  const hasAgentOverride =
    typeof configured === 'object' && configured !== null && configured.agentOverride
  const chatBound =
    chatAsksNoApprovals(fromProvider) || currentMode === 'own'
      ? switchPermissionBreadth(switchedMode)
      : switchPermissionBreadth(currentMode)
  const bound = hasAgentOverride
    ? Math.min(Math.max(chatBound, 0), Math.max(switchPermissionBreadth(switchedMode), 0))
    : Math.max(chatBound, 0)
  return switchPermissionBreadth(acceptedPick) > bound
    ? { mode: switchedMode, assignedByHost: true }
    : { mode: acceptedPick, assignedByHost: false }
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
