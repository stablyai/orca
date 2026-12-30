// Opening one of the bot's chats from this screen: Home Chat switches to its live tab (a /clear moved
// it past the chat id others name), and any other chat opens as its tab, as the desktop's does.
import { ensureBotHomeChat } from '../bots/core/host-bots-read'
import type { MobileSessionController } from './use-mobile-session-controller'

export type BotChatTabScope = Pick<
  MobileSessionController,
  | 'client'
  | 'routeBot'
  | 'sessionTabs'
  | 'activeSessionTabId'
  | 'switchSessionTab'
  | 'openNativeSession'
  | 'worktreeId'
>

export function openBotChatTab(
  chat: { chatId: string | null; home: boolean },
  scope: BotChatTabScope
): void {
  const { client, routeBot, sessionTabs, worktreeId } = scope
  const homeChatId = routeBot?.bot.chatSessionId
  const homeTab = homeChatId
    ? sessionTabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === homeChatId)
    : undefined
  if (chat.home && homeTab) {
    if (scope.activeSessionTabId !== homeTab.id) {
      scope.switchSessionTab(homeTab)
    }
    return
  }
  const sourceOf = (sessionId: string) => ({
    kind: 'history' as const,
    structuredSession: { sessionId, workspaceId: worktreeId }
  })
  const sessionId = chat.home ? (homeChatId ?? chat.chatId) : chat.chatId
  if (sessionId) {
    void scope.openNativeSession(sourceOf(sessionId))
  } else if (chat.home && client && routeBot) {
    // A bot whose Home Chat never started has none to open until its host starts one.
    void scope.openNativeSession(async (hostUpdate) => {
      const started = await ensureBotHomeChat(
        client,
        routeBot.bot.id,
        { failWhenDisconnected: true },
        hostUpdate
      )
      if (!started.sessionId) {
        return { refusal: started.refusal }
      }
      routeBot.refresh()
      return sourceOf(started.sessionId)
    })
  }
}
