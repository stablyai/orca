import { agentArgsSetPermission } from '#shared/agent-launch/permissions/agent-permission-args'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { newChatPermissionModeForSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import type { AgentLaunchPreferences } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { AgentStartupSettings } from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { workerChatPermissionMode, type CoordinatorChatPermission } from '../worker-chat-permission'

/** `--env` turned this chat into a terminal, so the terminal keeps the permission the chat would have had. */
export function withChatPermissionInTerminal<
  T extends { preferences: AgentLaunchPreferences | undefined }
>(
  launch: T,
  args: {
    mode: AgentLaunchModeReceipt
    env: Readonly<Record<string, string>> | undefined
    agent: TuiAgent | undefined
    parentPermission: CoordinatorChatPermission | undefined
    readSettings: () => AgentStartupSettings
  }
): T {
  const { agent, mode } = args
  const support = agent && agentChatPermissionModes(agent)
  if (!agent || !support || !args.env || mode.reason !== 'tui_launch_command') {
    return launch
  }
  const settings = args.readSettings()
  // With nothing to inherit, the chat would have started like any new chat.
  const permission = savedChatPermissionMode(
    support,
    workerChatPermissionMode(args.parentPermission, agent, settings) ??
      newChatPermissionModeForSettings(agent, settings)
  )
  // A permission flag saved as text outranks the launch's own choice, and a chat never reads it.
  if (
    permission !== 'full-access' &&
    permission !== 'own' &&
    [settings.agentDefaultArgs?.[agent], settings.agentCmdOverrides?.[agent]].some((text) =>
      agentArgsSetPermission(agent, text)
    )
  ) {
    throw new OrchestrationError(
      'capability_unsupported',
      `--env needs a terminal agent, and the saved ${agent} command or arguments set their own permission there, which could exceed the one a chat worker would get. Remove that flag in Settings, or start the worker without --env. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return { ...launch, preferences: { ...launch.preferences, mode: permission } }
}
