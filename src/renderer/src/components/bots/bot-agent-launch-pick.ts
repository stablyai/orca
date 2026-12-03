import type { AgentPickerDraft } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentChatPermissionModes } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isBotAgent, type BotAgent } from '../../../../shared/bot-types'
import { botLaunchFromChoices, type BotLaunch } from '../../../../shared/bots/bot-launch'

export type BotAgentSetup = {
  agent: BotAgent
  launch?: BotLaunch
  permissionMode?: AgentChatPermissionMode
}

/** The bot's permission override where `agent` offers it; otherwise the agent's default. */
export function permissionOn(
  agent: string,
  mode: AgentChatPermissionMode | undefined
): AgentChatPermissionMode | undefined {
  return agentChatPermissionModes(agent)?.modes.find((offered) => offered === mode)
}

/** What a pick in the bot's picker keeps: the choices made, and nothing for what follows the defaults. */
export function botAgentSetupFromDraft(agent: BotAgent, draft: AgentPickerDraft): BotAgentSetup {
  const launch = botLaunchFromChoices(draft.choices)
  const { permissionMode } = draft.choices
  return {
    agent,
    ...(launch ? { launch } : {}),
    ...(isAgentChatPermissionMode(permissionMode) ? { permissionMode } : {})
  }
}

/** `value` back on its agent's chat defaults, or none when it already is. A permission the picker
 *  doesn't offer stays. */
export function botAgentSetupOnDefaults(
  value: BotAgentSetup,
  withPermission: boolean
): BotAgentSetup | undefined {
  if (!value.launch && !(withPermission && value.permissionMode)) {
    return undefined
  }
  return {
    agent: value.agent,
    ...(!withPermission && value.permissionMode ? { permissionMode: value.permissionMode } : {})
  }
}

/** Resolves an `AgentLaunchPicker` pick into the next `BotAgentSetup`, or `null` when deferred/no-op. */
export function resolveBotAgentLaunchPick({
  agent,
  draft,
  currentAgent,
  carriedPermission,
  commitAgentOnTab
}: {
  agent: string
  draft?: AgentPickerDraft
  currentAgent: BotAgent
  carriedPermission?: AgentChatPermissionMode
  commitAgentOnTab: boolean
}): BotAgentSetup | null {
  if (!isBotAgent(agent)) {
    return null
  }
  if (draft) {
    return botAgentSetupFromDraft(agent, draft)
  }
  if (commitAgentOnTab && agent !== currentAgent) {
    const permissionMode = permissionOn(agent, carriedPermission)
    return { agent, ...(permissionMode ? { permissionMode } : {}) }
  }
  return null
}
