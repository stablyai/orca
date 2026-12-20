import { describe, expect, it, vi } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { unknownBotMemoryChatScope } from '../../shared/bots/bot-memory-chat-scope'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-link-index'
import type { Bot } from '../../shared/bot-types'
import { readBotMemoryChatScope, type BotMemoryChatScopeSources } from './bot-memory-chat-scope'

const BOT_FIELDS: Pick<Bot, 'chatSessionId' | 'shares' | 'members'> = {
  chatSessionId: 'home',
  members: [],
  shares: []
}
const OWNER_ASKER: BotRequestAsker = { kind: 'owner' }
const MEMBER_ASKER: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U2',
  workspaceId: 'T1',
  role: 'member'
}

function storeWith(links: readonly ExternalConversationLink[]): ExternalConversationLinkStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: link index reads only these store methods.
  return {
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [{ id: 'folder-1', externalConversations: [...links] }]
  } as unknown as ExternalConversationLinkStore
}

function sources(overrides: Partial<BotMemoryChatScopeSources> = {}): BotMemoryChatScopeSources {
  return {
    getBot: () => BOT_FIELDS,
    getLinkStore: () => storeWith([]),
    getOrchestrationDb: () => ({
      getBotConversationActsFor: () => ({ actsFor: [OWNER_ASKER] })
    }),
    rootOfSession: (sessionId) => `root-${sessionId}`,
    ...overrides
  }
}

describe('readBotMemoryChatScope', () => {
  it('reads the owner private Home Chat and verifies the raw session with the linker', () => {
    expect(readBotMemoryChatScope(sources(), { botId: 'bot-1', sessionId: 'home' })).toEqual({
      chatVisibility: 'private-home',
      isSharedChannel: false,
      requesterId: 'owner',
      isOwnerRequester: true,
      personalMemoryAllowed: true
    })
  })

  it('reads a verified shared Slack channel thread from host metadata', () => {
    const link: ExternalConversationLink = {
      source: 'slack',
      externalId: 'T1:C1:123.456:UBOT',
      sessionId: 'shared',
      agent: 'claude',
      paneKey: 'pane-shared',
      createdAt: 1
    }
    const getBotConversationActsFor = vi.fn(() => ({ actsFor: [MEMBER_ASKER] }))
    const scope = readBotMemoryChatScope(
      sources({
        getLinkStore: () => storeWith([link]),
        getOrchestrationDb: () => ({ getBotConversationActsFor })
      }),
      { botId: 'bot-1', sessionId: 'shared' }
    )
    expect(scope).toEqual({
      chatVisibility: 'shared-channel',
      isSharedChannel: true,
      externalWorkspaceId: 'T1',
      externalChannelId: 'C1',
      requesterId: 'U2',
      isOwnerRequester: false,
      personalMemoryAllowed: false
    })
    expect(getBotConversationActsFor).toHaveBeenCalledWith('root-shared')
  })

  it('fails closed whenever a host source is unavailable or throws', () => {
    const cases: BotMemoryChatScopeSources[] = [
      sources({ getBot: () => null }),
      sources({ getBot: () => undefined }),
      sources({ getLinkStore: () => null }),
      sources({ getLinkStore: () => undefined }),
      sources({
        getOrchestrationDb: () => null
      }),
      sources({
        getLinkStore: () => {
          throw new Error('store unavailable')
        }
      }),
      sources({
        getOrchestrationDb: () => {
          throw new Error('db unavailable')
        }
      }),
      sources({
        getLinkStore: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: throwing store double for fail-closed test.
          ({
            getRepos: () => [],
            getAllWorktreeMeta: () => {
              throw new Error('links unavailable')
            }
          }) as unknown as ExternalConversationLinkStore
      }),
      sources({
        getOrchestrationDb: () => ({
          getBotConversationActsFor: () => {
            throw new Error('acts unavailable')
          }
        })
      })
    ]
    for (const source of cases) {
      expect(readBotMemoryChatScope(source, { botId: 'bot-1', sessionId: 'home' })).toEqual(
        unknownBotMemoryChatScope()
      )
    }
  })
})
