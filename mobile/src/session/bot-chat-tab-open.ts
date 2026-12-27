// it past the chat id others name), and any other chat opens as its tab, as the desktop's does.
// Opening one of the bot's chats from this screen: Home Chat switches to its live tab (a /clear moved
import { ensureBotHomeChat } from '../bots/core/host-bots-read'
import type { MobileSessionGroups } from './mobile-session-groups'
import type { OpenMobileNativeSessionOptions } from './use-mobile-structured-session-opening'

export type BotChatTabScope = Pick<MobileSessionGroups['route'], 'worktreeId'> &
  Pick<MobileSessionGroups['connection'], 'client'> &
  Pick<MobileSessionGroups['tabState'], 'sessionTabs' | 'activeSessionTabId'> &
  Pick<MobileSessionGroups['tabSwitching'], 'switchSessionTab'> &
  Pick<MobileSessionGroups['bot'], 'routeBot'> &
  MobileSessionGroups['nativeSessions']

export function openBotChatTab(
  chat: { chatId: string | null; home: boolean },
  scope: BotChatTabScope,
  options?: OpenMobileNativeSessionOptions
): Promise<void> | undefined {
  const { client, routeBot, sessionTabs, worktreeId } = scope
  const homeChatId = routeBot?.bot.chatSessionId
  const homeTab = homeChatId
    ? sessionTabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === homeChatId)
    : undefined
  if (chat.home && homeTab && !options?.page) {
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
    return scope.openNativeSession(sourceOf(sessionId), options)
  } else if (chat.home && routeBot) {
    // A bot whose Home Chat never started has none to open until its host starts one.
    return scope.openNativeSession(async (hostUpdate) => {
      if (!client) {
        return { refusal: null }
      }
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
