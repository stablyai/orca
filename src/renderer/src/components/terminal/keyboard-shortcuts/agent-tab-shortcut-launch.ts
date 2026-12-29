import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { botNewChatLaunch } from '../../bots/chats/use-bot-new-chat-launch'
import { toast } from 'sonner'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { readBots, readBotHostListed } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isBotAgent } from '../../../../../shared/bot-types'
import { botLaunchSeedOptions } from '../../../../../shared/bots/chats/bot-launch'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent
} from '../../../../../shared/bots/work/workspace-agent-resolution'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { useAppStore } from '../../../store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  captureAgentTabLaunchContext,
  type AgentTabLaunchContext
} from '../../../lib/agent-session/launch/pane/agent-tab-launch-context'
import type { TerminalAgentTabShortcut } from './terminal-agent-tab-shortcut'
import { launchCustomAcpAgentChat } from '@/lib/agent-session/launch/new-tab/launch-custom-acp-agent-chat'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

/** New Agent for a team Member: a side chat with the bot, or why there is none here. False for others. */
export function startsMemberSideChat(workspaceId: string, agent: TuiAgent | null): boolean {
  const reason = workspaceMemberReason(useAppStore.getState(), workspaceId)
  const bot = reason && resolveWorkspaceAgent(readBots(), workspaceId)?.agent
  const chosen = agent ?? (bot ? bot.agent : null)
  if (bot && chosen && isBotAgent(chosen)) {
    botNewChatLaunch(bot, workspaceId).startSideChat(chosen)
  } else if (reason) {
    toast.error(reason)
  }
  return reason !== null
}

/** The bot whose home `worktreeId` is. */
export function botOfHome(worktreeId: string) {
  const state = useAppStore.getState()
  if (!workspaceMayHaveAgent(worktreeId) || !selectBotsEnabled(state)) {
    return undefined
  }
  const host = getKnownExecutionHostIdForWorktree(state, worktreeId)
  return (host && resolveWorkspaceAgent(readBots(), worktreeId, host)?.agent) || undefined
}

/** A bot home's saved model, effort and access for a new chat with `agent` there. */
export function botChatDefaults(worktreeId: string, agent: TuiAgent) {
  const bot = isBotAgent(agent) ? botOfHome(worktreeId) : undefined
  if (!bot || !readBotHostListed(bot.hostId)) {
    return undefined
  }
  const options = bot.agent === agent ? botLaunchSeedOptions(bot.launch) : undefined
  const permission = bot.permissionMode && newChatPermissionMode(agent, bot.permissionMode)
  return permission ? { ...options, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission } : options
}

function launchAgentTab(
  worktreeId: string,
  agent: TuiAgent,
  { groupId, focusIntent }: AgentTabLaunchContext
): void {
  launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    focusIntent,
    agent,
    worktreeId,
    groupId,
    chatSessionOptions: botChatDefaults(worktreeId, agent),
    launchSource: 'shortcut'
  })
}

/** Launch a resolved new-agent-tab shortcut in the pane it was pressed in, waiting on detection if needed. */
export function launchAgentTabShortcut(
  worktreeId: string,
  {
    agent,
    pendingAgent,
    customAgent,
    groupId
  }: Pick<TerminalAgentTabShortcut, 'agent' | 'pendingAgent' | 'customAgent'> & {
    groupId?: string
  },
  isTargetCurrent: () => boolean
): void {
  if (startsMemberSideChat(worktreeId, agent)) {
    return
  }
  const context = captureAgentTabLaunchContext(worktreeId, groupId)
  if (customAgent) {
    launchCustomAcpAgentChat({
      agent: customAgent.id,
      worktreeId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      groupId: context.groupId,
      focusIntent: context.focusIntent
    })
    return
  }
  if (agent) {
    launchAgentTab(worktreeId, agent, context)
    return
  }
  void pendingAgent?.then((settledAgent) => {
    // Why: a slow host probe must not open a tab in a pane (or on a host) the user has since left.
    const targetCurrent = isTargetCurrent()
    if (settledAgent && targetCurrent) {
      launchAgentTab(worktreeId, settledAgent, context)
      return
    }
    context.focusIntent.cancel()
    if (targetCurrent) {
      toast.message(
        translate(
          'auto.components.Terminal.5b2c1a9e44',
          'No agent CLI detected — install one or pick a default agent in Settings.'
        )
      )
    }
  })
}

export function launchFloatingWorkspaceAgentShortcut(
  shortcut: Pick<TerminalAgentTabShortcut, 'agent' | 'pendingAgent' | 'customAgent'>
): void {
  launchAgentTabShortcut(FLOATING_TERMINAL_WORKTREE_ID, shortcut, () =>
    selectFloatingWorkspacePanelVisible(useAppStore.getState())
  )
}
