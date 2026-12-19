import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import {
  openBotHome,
  readBots,
  readBotsEnabled,
  refreshBotHost,
  refreshBots
} from '@/lib/bot-catalog'
import { fetchBotHomeFolders } from '@/lib/bot-link-open'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store/index'
import { isBotGroupMemberSession } from '../../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type BotNotificationChatOpenResult = 'opened' | 'not-bot' | 'stale'

async function resolveBotForWorkspace(worktreeId: string, executionHostId?: ExecutionHostId) {
  if (!readBotsEnabled()) {
    return null
  }
  const find = () =>
    executionHostId
      ? findBotByWorkspace(readBots(), worktreeId, executionHostId)
      : findBotByWorkspace(readBots(), worktreeId)
  const existing = find()
  if (existing) {
    return existing
  }
  await (executionHostId ? refreshBotHost(executionHostId) : refreshBots()).catch(() => {})
  return find()
}

export async function openNotifiedBotItem(
  worktreeId: string,
  itemUid: string,
  executionHostId?: ExecutionHostId
): Promise<boolean> {
  const intent = watchChatOpenIntent()
  try {
    const bot = await resolveBotForWorkspace(worktreeId, executionHostId)
    if (!bot || intent.moved()) {
      return false
    }
    let openedHome = intent.navigate(() => runFromOwnerRouting(() => openBotHome(bot)))
    if (!openedHome) {
      await fetchBotHomeFolders(bot).catch(() => {})
      if (intent.moved()) {
        return false
      }
      openedHome = intent.navigate(() => runFromOwnerRouting(() => openBotHome(bot)))
    }
    if (!openedHome) {
      return false
    }
    intent.navigate(() => runFromOwnerRouting(() => openBotItem(bot, itemUid)))
    return true
  } finally {
    intent.stop()
  }
}

export async function openNotifiedBotChat(
  worktreeId: string,
  sessionId: string,
  executionHostId?: ExecutionHostId
): Promise<BotNotificationChatOpenResult> {
  const intent = watchChatOpenIntent()
  let handedOff = false
  try {
    if (!isBotGroupMemberSession(sessionId)) {
      const bot = await resolveBotForWorkspace(worktreeId, executionHostId)
      if (intent.moved()) {
        return 'stale'
      }
      if (!bot) {
        return 'not-bot'
      }
      if (!useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) {
        await fetchBotHomeFolders(bot).catch(() => {})
        if (intent.moved()) {
          return 'stale'
        }
      }
    }
    const { activateAiVaultStructuredSession } =
      await import('@/lib/agent-session/open/activate-ai-vault-structured-session')
    if (intent.moved()) {
      return 'stale'
    }
    intent.stop()
    handedOff = true
    const opened = await activateAiVaultStructuredSession({
      structuredSession: { sessionId, workspaceId: worktreeId },
      ...(executionHostId ? { executionHostId } : {})
    })
    return opened ? 'opened' : 'stale'
  } finally {
    if (!handedOff) {
      intent.stop()
    }
  }
}
