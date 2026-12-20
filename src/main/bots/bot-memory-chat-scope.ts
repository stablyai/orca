import type { Bot } from '../../shared/bot-types'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import {
  classifyBotMemoryChatScope,
  unknownBotMemoryChatScope,
  type BotMemoryChatScope
} from '../../shared/bots/bot-memory-chat-scope'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-link-index'
import { findLinksForSession } from '../external-conversations/external-conversation-links'

export type BotMemoryChatScopeSources = {
  getBot: (botId: string) => Pick<Bot, 'chatSessionId' | 'shares' | 'members'> | null | undefined
  getLinkStore: () => ExternalConversationLinkStore | null | undefined
  getOrchestrationDb: () =>
    | {
        getBotConversationActsFor(
          sessionId: string
        ): { actsFor: readonly BotRequestAsker[] } | undefined
      }
    | null
    | undefined
  rootOfSession: (sessionId: string) => string
}

export function readBotMemoryChatScope(
  sources: BotMemoryChatScopeSources,
  input: { botId: string; sessionId: string }
): BotMemoryChatScope {
  try {
    const bot = sources.getBot(input.botId)
    const store = sources.getLinkStore()
    const db = sources.getOrchestrationDb()
    if (!bot || !store || !db) {
      return unknownBotMemoryChatScope()
    }
    const links = findLinksForSession(store, input.sessionId).map(({ link }) => link)
    const askers =
      db.getBotConversationActsFor(sources.rootOfSession(input.sessionId))?.actsFor ?? []
    const homeOf = botHomeOfSession(bot, input.sessionId, sources.rootOfSession)
    return classifyBotMemoryChatScope({
      bot,
      sessionId: input.sessionId,
      homeOf,
      links,
      askers
    })
  } catch {
    return unknownBotMemoryChatScope()
  }
}
