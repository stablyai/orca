// it past the chat id others name), and any other chat opens as its tab, as the desktop's does.
// Opening one of the bot's chats from this screen: Home Chat switches to its live tab (a /clear moved
import { ensureBotHomeChat } from '../bots/core/host-bots-read'
import type { BotChatTarget } from '../bots/items/item-chat-target'
import type { MobileSessionGroups } from './mobile-session-groups'

export type BotChatTabScope = Pick<MobileSessionGroups['route'], 'worktreeId'> &
  Pick<MobileSessionGroups['connection'], 'client'> &
  Pick<MobileSessionGroups['tabState'], 'sessionTabs' | 'activeSessionTabId'> &
  Pick<MobileSessionGroups['tabSwitching'], 'switchSessionTab'> &
  Pick<MobileSessionGroups['bot'], 'routeBot'> &
  MobileSessionGroups['nativeSessions']

export function openBotChatTab(
  chat: BotChatTarget,
  scope: BotChatTabScope,
  onOpened?: (chat: { id: string; sessionId: string }) => void
): void {
  const { client, routeBot, sessionTabs, worktreeId } = scope
  const homeChatId = routeBot?.bot.chatSessionId
  const homeTab = homeChatId
    ? sessionTabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === homeChatId)
    : undefined
  if (chat.home && homeTab && homeChatId) {
    onOpened?.({ id: homeTab.id, sessionId: homeChatId })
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
  const options = { onOpened }
  if (sessionId) {
    void scope.openNativeSession(sourceOf(sessionId), options)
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
    }, options)
  }
}
