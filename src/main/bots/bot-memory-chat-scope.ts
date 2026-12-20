import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../shared/bots/bot-acts-for'
import {
  classifyBotMemoryChatScope,
  unknownBotMemoryChatScope,
  type BotMemoryChatScope
} from '../../shared/bots/bot-memory-chat-scope'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import { readConnectorMessageAsker } from '../../shared/connector-message-asker'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-link-index'
import { findLinksForSession } from '../external-conversations/external-conversation-links'
import { stampedPerson, workspaceOfConversation } from './bot-stamped-askers'
import { botMessageTypist } from './bot-typed-in-orca'

export type BotMemoryChatScopeSources = {
  getBot: (botId: string) => Pick<Bot, 'chatSessionId' | 'shares' | 'members'> | null | undefined
  getLinkStore: () => ExternalConversationLinkStore | null | undefined
  rootOfSession: (sessionId: string) => string
}

function currentTurnIdentity(
  bot: Pick<Bot, 'shares'>,
  opener: AgentJournalMessageItem,
  links: readonly ExternalConversationLink[]
): { askers: BotRequestAsker[]; requesterPlaceId?: string } {
  if (opener.from || opener.memorySource || opener.automationRun) {
    return { askers: [{ kind: 'unknown' }] }
  }
  if (opener.asker || opener.origin === 'connector') {
    const stored = readConnectorMessageAsker(opener.asker)
    if (!stored) {
      return { askers: [{ kind: 'unknown' }] }
    }
    const link = links.length === 1 ? links[0] : undefined
    const workspaceId = link ? workspaceOfConversation(link) : null
    return {
      askers: [stampedPerson(stored, workspaceId)],
      requesterPlaceId: stored.place.id
    }
  }
  const typist = botMessageTypist(bot, opener.typedBy)
  return {
    askers: typist === 'owner' ? [...OWNER_ACTS_FOR] : typist ? [typist] : [{ kind: 'unknown' }]
  }
}

export function readBotMemoryChatScope(
  sources: BotMemoryChatScopeSources,
  input: { botId: string; sessionId: string; opener: AgentJournalMessageItem }
): BotMemoryChatScope {
  try {
    const bot = sources.getBot(input.botId)
    const store = sources.getLinkStore()
    if (!bot || !store) {
      return unknownBotMemoryChatScope()
    }
    const links = findLinksForSession(store, input.sessionId).map(({ link }) => link)
    const { askers, requesterPlaceId } = currentTurnIdentity(bot, input.opener, links)
    const homeOf = botHomeOfSession(bot, input.sessionId, sources.rootOfSession)
    return classifyBotMemoryChatScope({
      bot,
      sessionId: input.sessionId,
      homeOf,
      links,
      askers,
      ...(requesterPlaceId !== undefined ? { requesterPlaceId } : {})
    })
  } catch {
    return unknownBotMemoryChatScope()
  }
}
