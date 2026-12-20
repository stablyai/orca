import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorMessageAsker } from '../../shared/connector-message-asker'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { unknownBotMemoryChatScope } from '../../shared/bots/bot-memory-chat-scope'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-link-index'
import { readBotMemoryChatScope, type BotMemoryChatScopeSources } from './bot-memory-chat-scope'

const BOT_FIELDS: Pick<Bot, 'chatSessionId' | 'shares' | 'members'> = {
  chatSessionId: 'home',
  members: [],
  shares: []
}
const MEMBER_ASKER: ConnectorMessageAsker = {
  source: 'slack',
  userId: 'U2',
  role: 'member',
  place: { kind: 'public_channel', id: 'C1' }
}
const OWNER_ASKER: ConnectorMessageAsker = {
  source: 'slack',
  userId: 'U1',
  role: 'owner',
  place: { kind: 'public_channel', id: 'C1' }
}

function storeWith(links: readonly ExternalConversationLink[]): ExternalConversationLinkStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: link index reads only these store methods.
  const store = {
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [{ id: 'folder-1', externalConversations: [...links] }]
  } as unknown as ExternalConversationLinkStore
  return store
}

function throwingStore(): ExternalConversationLinkStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: throwing store double for fail-closed test.
  const store = {
    getRepos: () => [],
    getAllWorktreeMeta: () => {
      throw new Error('links unavailable')
    }
  } as unknown as ExternalConversationLinkStore
  return store
}

function sources(overrides: Partial<BotMemoryChatScopeSources> = {}): BotMemoryChatScopeSources {
  return {
    getBot: () => BOT_FIELDS,
    getLinkStore: () => storeWith([]),
    rootOfSession: (sessionId) => `root-${sessionId}`,
    ...overrides
  }
}

function slackThreadLink(sessionId = 'shared'): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:C1:123.456:UBOT',
    sessionId,
    agent: 'claude',
    paneKey: `pane-${sessionId}`,
    createdAt: 1
  }
}

function hostMessage(): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    typedBy: { by: 'host' },
    blocks: [{ type: 'text', text: 'owner text' }]
  }
}

function connectorMessage(asker: ConnectorMessageAsker): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    origin: 'connector',
    asker,
    blocks: [{ type: 'text', text: 'connector text' }]
  }
}

describe('readBotMemoryChatScope', () => {
  it('reads the owner private Home Chat from the current host-typed opener', () => {
    expect(
      readBotMemoryChatScope(sources(), {
        botId: 'bot-1',
        sessionId: 'home',
        opener: hostMessage()
      })
    ).toEqual({
      chatVisibility: 'private-home',
      isSharedChannel: false,
      requesterId: 'owner',
      isOwnerRequester: true,
      personalMemoryAllowed: true
    })
  })

  it('binds each shared Slack thread turn to its own verified speaker', () => {
    const link = { ...slackThreadLink(), opener: { role: 'member' as const } }
    const read = (asker: ConnectorMessageAsker) =>
      readBotMemoryChatScope(sources({ getLinkStore: () => storeWith([link]) }), {
        botId: 'bot-1',
        sessionId: 'shared',
        opener: connectorMessage(asker)
      })
    const member = read(MEMBER_ASKER)
    expect(member).toEqual({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'U2',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    })
    expect(read(OWNER_ASKER)).toMatchObject({
      chatVisibility: 'shared-channel',
      requesterId: 'owner',
      isOwnerRequester: true
    })
    expect(read({ ...MEMBER_ASKER, userId: 'U3' })).toMatchObject({
      chatVisibility: 'shared-channel',
      requesterId: 'U3',
      isOwnerRequester: false
    })
  })

  it('fails closed when the current opener conflicts with the linked Slack place or lacks identity', () => {
    const link = slackThreadLink()
    const missingAsker: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      blocks: []
    }
    const scopeFor = (opener: AgentJournalMessageItem) =>
      readBotMemoryChatScope(sources({ getLinkStore: () => storeWith([link]) }), {
        botId: 'bot-1',
        sessionId: 'shared',
        opener
      })
    for (const opener of [
      connectorMessage({ ...MEMBER_ASKER, place: { kind: 'public_channel', id: 'C2' } }),
      connectorMessage({ ...MEMBER_ASKER, place: { kind: 'public_channel', id: 'C9' } }),
      missingAsker
    ]) {
      expect(scopeFor(opener)).toEqual(unknownBotMemoryChatScope())
    }
    expect(scopeFor({ ...hostMessage(), typedBy: { by: 'agent' } })).toEqual(
      unknownBotMemoryChatScope()
    )
  })

  it('fails closed whenever a host source is unavailable or throws', () => {
    const cases: BotMemoryChatScopeSources[] = [
      sources({ getBot: () => null }),
      sources({ getBot: () => undefined }),
      sources({ getLinkStore: () => null }),
      sources({ getLinkStore: () => undefined }),
      sources({
        getLinkStore: () => {
          throw new Error('store unavailable')
        }
      }),
      sources({ getLinkStore: throwingStore }),
      sources({
        rootOfSession: () => {
          throw new Error('resolver unavailable')
        }
      })
    ]
    for (const source of cases) {
      expect(
        readBotMemoryChatScope(source, {
          botId: 'bot-1',
          sessionId: 'home',
          opener: hostMessage()
        })
      ).toEqual(unknownBotMemoryChatScope())
    }
  })
})
