import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { watchChatOpenIntent } from './agent-session/open/chat-open-intent'
import {
  watchChatOpenPickFence,
  type ChatOpenPickFence
} from './agent-session/open/chat-open-still-wanted'
import { readHostBots } from './bot-catalog-snapshot'
import type { BotHomeOpenOptions } from './shared-bot-pending-open'
import { routeBotHomeTabToOwner } from './workspace/ownership/route-bot-open'
import { isTabOwnedByThisWindow } from './workspace/ownership/window-ownership-client'

export async function routeBotHomeOpen(
  bot: Bot,
  readChatSessionId: () => Promise<string | null>,
  options?: BotHomeOpenOptions
): Promise<boolean | null> {
  const confirmation = options?.requireHome ? new AbortController() : undefined
  const routingIntent = confirmation
    ? watchChatOpenIntent(undefined, () => confirmation.abort())
    : undefined
  const routingPickFence = confirmation
    ? watchChatOpenPickFence({
        worktreeId:
          useAppStore.getState().activeWorktreeId ?? folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId: bot.chatSessionId ?? undefined,
        onSuperseded: () => confirmation.abort()
      })
    : undefined
  try {
    return await routeBotHomeTabToOwner(
      bot,
      async () => {
        const sessionId = await readChatSessionId()
        routingPickFence?.setSessionId(sessionId)
        return sessionId
      },
      () =>
        options?.current?.() !== false &&
        !routingIntent?.moved() &&
        routingPickFence?.stillWanted() !== false,
      { draft: options?.draft, confirmation: confirmation?.signal }
    )
  } finally {
    routingPickFence?.stop()
    routingIntent?.stop()
  }
}

export function confirmCachedBotHome(
  bot: Bot,
  worktreeId: string,
  homeOpened: boolean,
  pickFence: ChatOpenPickFence,
  stillWanted: (sessionId: string | null) => boolean
): boolean {
  // The early workspace switch isn't proof that Home is shown. The catalog can already
  // know the exact Home even when this open's host lookup did not return a session.
  const cachedBot = readHostBots(bot.hostId).find((entry) => entry.id === bot.id) ?? bot
  const cachedHomeId = cachedBot.chatSessionId
  pickFence.setSessionId(cachedHomeId)
  const state = useAppStore.getState()
  const active = selectActiveTabForWorktree(state, worktreeId)
  return (
    homeOpened &&
    cachedHomeId !== null &&
    stillWanted(cachedHomeId) &&
    state.activeWorktreeId === worktreeId &&
    active?.contentType === 'agent-session' &&
    active.entityId === cachedHomeId &&
    isTabOwnedByThisWindow(worktreeId, active.id, bot.hostId)
  )
}
