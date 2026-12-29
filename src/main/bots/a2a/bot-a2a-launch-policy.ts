import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { existingBotA2aStoreForHost, hasKnownBotA2aSession } from './bot-a2a-services'
import { activeBotA2aSession, matchesBotA2aAudience } from './bot-a2a-session-authority'
import type { BotA2aStore } from './bot-a2a-store'
import type { BotA2aSessionPolicy } from './bot-a2a-session-policy'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'

export function botA2aLaunchPolicy(
  runtime: object,
  audience: (sessionId: string) => BotConversationActsFor | undefined
): BotA2aSessionPolicy {
  const isExternal = (sessionId: string) =>
    activeBotA2aSession(runtime, sessionId) !== undefined ||
    hasKnownBotA2aSession(runtime, sessionId) ||
    audience(sessionId)?.actsFor.some((asker) => asker.kind === 'external') === true
  const verifyExternal = (store: BotA2aStore | undefined, sessionId: string, botId: string) => {
    const active = activeBotA2aSession(runtime, sessionId)
    const publication = store?.publication(botId)
    if (
      !store ||
      !active ||
      active.botId !== botId ||
      !publication ||
      publication.id !== active.context.publicationId ||
      !store.authorized(publication, active.context.clientId) ||
      !active.wanted() ||
      !matchesBotA2aAudience(audience(sessionId), active.context.clientId)
    ) {
      throw new Error('External A2A session authorization could not be confirmed')
    }
    return publication
  }
  return {
    isSession: isExternal,
    verifyLaunch: async (sessionId, botId, externalExpected) => {
      let store: BotA2aStore | undefined
      try {
        store = await existingBotA2aStoreForHost(runtime)
      } catch {
        if (
          !externalExpected &&
          !isExternal(sessionId) &&
          actsForOwner(audience(sessionId)?.actsFor ?? [])
        ) {
          return
        }
        throw new Error('External A2A session authorization could not be confirmed')
      }
      if (externalExpected || isExternal(sessionId)) {
        verifyExternal(store, sessionId, botId)
      }
    },
    instructions: async (botId, sessionId) => {
      const a2aStore = await existingBotA2aStoreForHost(runtime)
      const publication = verifyExternal(a2aStore, sessionId, botId)
      return `You are an Orca Bot answering an external A2A client. Only this conversation and the following owner-published description are available. You have no tools, filesystem access, shared memory or access to other conversations.\n\n${publication.description}`
    }
  }
}
