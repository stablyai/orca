import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { botNewChatLaunch } from '../../bots/chats/use-bot-new-chat-launch'
import { toast } from 'sonner'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { readBots, readBotHostListed } from '@/lib/bot-catalog-snapshot'
import { readRegisteredAgentPermissionModes } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { worktreeLaunchWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { resolveShortcutSurfaceLaunch } from './agent-tab-shortcut-surface'
import { isBotAgent } from '#shared/bot-types'
import { botLaunchSeedOptions } from '#shared/bots/chats/bot-launch'
import {
  resolveWorkspaceAgent,
  workspaceMayHaveAgent
} from '#shared/bots/work/workspace-agent-resolution'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { useAppStore } from '../../../store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  captureAgentTabLaunchContext,
  type AgentTabLaunchContext
} from '../../../lib/agent-session/launch/pane/agent-tab-launch-context'
import type { TerminalAgentTabShortcut } from './terminal-agent-tab-shortcut'

/** New Agent for a team Member: a side chat with the bot, or why there is none here. False for others. */
export function startsMemberSideChat(workspaceId: string, agent: string | null): boolean {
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
export function botChatDefaults(worktreeId: string, agent: string) {
  const bot = isBotAgent(agent) ? botOfHome(worktreeId) : undefined
  if (!bot || !readBotHostListed(bot.hostId)) {
    return undefined
  }
  const options = bot.agent === agent ? botLaunchSeedOptions(bot.launch) : undefined
  const permission =
    bot.permissionMode &&
    newChatPermissionMode(
      agent,
      bot.permissionMode,
      readRegisteredAgentPermissionModes(agent, bot.hostId)
    )
  return permission ? { ...options, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission } : options
}

async function launchAgentTab(
  worktreeId: string,
  agent: TuiAgent,
  { groupId, focusIntent }: AgentTabLaunchContext,
  isTargetCurrent: () => boolean
): Promise<void> {
  const state = useAppStore.getState()
  const remoteOwner =
    parseExecutionHostId(getKnownExecutionHostIdForWorktree(state, worktreeId))?.kind === 'runtime'
  let surface: ReturnType<typeof resolveShortcutSurfaceLaunch> = {}
  if (remoteOwner) {
    try {
      const preferences = await ensureAgentLaunchPreferences(
        state,
        worktreeLaunchWorkspace(worktreeId)
      )
      if (!isTargetCurrent()) {
        focusIntent.cancel()
        return
      }
      surface = resolveShortcutSurfaceLaunch(preferences, agent, remoteOwner)
    } catch {
      focusIntent.cancel()
      return
    }
  }
  launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    focusIntent,
    agent,
    worktreeId,
    groupId,
    chatSessionOptions: botChatDefaults(worktreeId, agent),
    launchSource: 'shortcut',
    ...surface
  })
}

/** Launch a resolved new-agent-tab shortcut in the pane it was pressed in, waiting on detection if needed. */
export function launchAgentTabShortcut(
  worktreeId: string,
  {
    agent,
    pendingAgent,
    groupId
  }: Pick<TerminalAgentTabShortcut, 'agent' | 'pendingAgent'> & {
    groupId?: string
  },
  isTargetCurrent: () => boolean
): void {
  if (startsMemberSideChat(worktreeId, agent)) {
    return
  }
  const context = captureAgentTabLaunchContext(worktreeId, groupId)
  if (agent) {
    void launchAgentTab(worktreeId, agent, context, isTargetCurrent)
    return
  }
  void pendingAgent?.then((settledAgent) => {
    // Why: a slow host probe must not open a tab in a pane (or on a host) the user has since left.
    const targetCurrent = isTargetCurrent()
    if (settledAgent && targetCurrent) {
      void launchAgentTab(worktreeId, settledAgent, context, isTargetCurrent)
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
  shortcut: Pick<TerminalAgentTabShortcut, 'agent' | 'pendingAgent'>
): void {
  launchAgentTabShortcut(FLOATING_TERMINAL_WORKTREE_ID, shortcut, () =>
    selectFloatingWorkspacePanelVisible(useAppStore.getState())
  )
}
