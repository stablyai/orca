import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { botHomeMode, type Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  activateStructuredAgentSessionById,
  activateStructuredAgentSessionTabOnOwner
} from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { botTarget, type BotRef } from '../bot-hosts'
import { clearPendingBotKickoffPrompt, openBotCliHomeTab } from './bot-home-cli-tab'

export type BotHomeRpcOptions = Parameters<typeof callRuntimeRpc>[3]

export type OpenBotHomeTabOptions = {
  draft?: string
  kickoffPrompt?: string
  rpc?: BotHomeRpcOptions
}

export function openBotHomeWorkspace(
  bot: Bot,
  options?: { providesInitialSurface?: boolean }
): boolean {
  const opened = activateAndRevealFolderWorkspace(bot.folderWorkspaceId, {
    executionHostId: bot.hostId,
    // Bots are not rows of the workspace list, so there is nothing there to reveal.
    revealInSidebar: false,
    ...(options?.providesInitialSurface ? { providesInitialSurface: true } : {})
  })
  return opened !== false
}

export async function openBotHomeSurfaceTab(
  bot: Bot,
  openChat: (bot: BotRef, rpc?: BotHomeRpcOptions) => Promise<string | null>,
  options?: OpenBotHomeTabOptions
): Promise<boolean> {
  if (botHomeMode(bot) === 'cli') {
    return openBotCliHomeTab(bot, openBotHomeWorkspace, options)
  }
  clearPendingBotKickoffPrompt(bot)
  cancelPendingBotThreadOpen()
  // Home exists before the page opens, so the page lands on it rather than on a new terminal.
  const chatSessionId = await openChat(bot, options?.rpc).catch((error: unknown) => {
    if (options?.rpc) {
      throw error
    }
    console.error('Failed to open the bot chat:', error)
    return null
  })
  await useAppStore
    .getState()
    .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
  if (!openBotHomeWorkspace(bot)) {
    return false
  }
  if (!chatSessionId) {
    return false
  }
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  // An open Home switches here; one not in this window yet opens when the host's activation arrives.
  if (!activateStructuredAgentSessionById({ worktreeId, sessionId: chatSessionId })) {
    activateStructuredAgentSessionTabOnOwner(worktreeId, chatSessionId)
  }
  if (options?.draft) {
    appendNativeChatDraftCache(structuredAgentSessionDraftScopeKey(chatSessionId), options.draft)
    requestNativeChatComposerFocus(structuredAgentSessionTabId(chatSessionId), {
      revealDraft: true
    })
  }
  return true
}
