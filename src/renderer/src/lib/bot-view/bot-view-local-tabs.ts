import { toast } from 'sonner'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WindowWorkspaceRef } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { translate } from '@/i18n/i18n'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { botHostTarget } from '@/lib/bot-hosts'
import { readSharedBotPendingOpen } from '@/lib/shared-bot-pending-open'
import { openBotInNewWindow } from '@/lib/workspace/ownership/window-ownership-rpc'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store/index'

export async function handleOpenRemoteBotInNewWindow(ref: WindowWorkspaceRef): Promise<void> {
  const bot = findBotByWorkspace(readHostBots(ref.hostId), ref.workspaceKey, ref.hostId)
  if (!bot) {
    return
  }
  const result = await openBotInNewWindow({
    hostId: ref.hostId,
    botId: bot.id,
    homeWorkspaceKey: ref.workspaceKey,
    title: bot.name
  })
  if (!result.ok) {
    toast.error(translate('bots.windowMenu.failed', 'Could not open bot in a new window.'))
  }
}

export function openBotViewChatTab(args: {
  readonly worktreeId: string
  readonly executionHostId: ExecutionHostId
  readonly sessionId: string
  readonly agent?: AgentType
  readonly label?: string
  readonly activate?: boolean
}): string {
  const { worktreeId, executionHostId, sessionId, agent, activate = true } = args
  const state = useAppStore.getState()
  const existing = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
  )
  if (existing) {
    if (activate) {
      state.focusGroup(worktreeId, existing.groupId)
      state.activateTab(existing.id, { worktreeId })
      state.setActiveTabType('agent-session', worktreeId)
      requestNativeChatComposerFocus(existing.id)
    }
    return existing.id
  }
  const tabId = structuredAgentSessionTabId(sessionId)
  const label = args.label?.trim() || (agent ? defaultAgentChatLabel(agent) : 'Chat')
  const tab = state.createUnifiedTab(worktreeId, 'agent-session', {
    id: tabId,
    entityId: sessionId,
    executionHostId,
    ...(agent ? { agentSessionAgent: agent } : {}),
    label,
    activate
  })
  if (activate) {
    state.setActiveTabType('agent-session', worktreeId)
    requestNativeChatComposerFocus(tab.id)
  }
  return tab.id
}

export async function openBotViewHomeTab(args: {
  readonly bot: Bot
  readonly draft?: string
  readonly current?: () => boolean
  readonly openHome: (bot: Bot) => boolean
  readonly readChatSessionId: () => Promise<string | null>
}): Promise<boolean> {
  const { bot, draft, current, openHome, readChatSessionId } = args
  const intent = watchChatOpenIntent()
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  let callerCurrentActive = true
  const callerCurrent = (): boolean =>
    callerCurrentActive ? current?.() !== false : readSharedBotPendingOpen() === null
  const stillWanted = (): boolean => callerCurrent() && !intent.moved()
  try {
    if (!useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) {
      await useAppStore.getState().fetchFolderWorkspaces({
        runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
      })
    }
    if (!stillWanted()) {
      return false
    }
    const before = callerCurrent()
    const opened = intent.navigate(() => openHome(bot))
    if (opened && before && !callerCurrent()) {
      callerCurrentActive = false
    }
    if (!opened) {
      return false
    }
    const chatSessionId = bot.chatSessionId ?? (await readChatSessionId())
    if (!stillWanted()) {
      return false
    }
    if (chatSessionId) {
      intent.navigate(() => {
        openBotViewChatTab({
          worktreeId,
          executionHostId: bot.hostId,
          sessionId: chatSessionId,
          agent: bot.agent
        })
      })
      if (draft) {
        appendNativeChatDraftCache(structuredAgentSessionDraftScopeKey(chatSessionId), draft)
        requestNativeChatComposerFocus(structuredAgentSessionTabId(chatSessionId), {
          revealDraft: true
        })
      }
    }
    return true
  } finally {
    intent.stop()
  }
}
