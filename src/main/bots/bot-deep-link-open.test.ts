import { describe, expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { DeepLinkState } from '../startup/deep-link-state'
import { openBotDeepLink } from './bot-deep-link-open'

function makeLinkStore(
  folders: readonly { id: string; externalConversations: ExternalConversationLink[] }[]
): ExternalConversationLinkStore {
  return {
    getRepos: () => [],
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => folders
  }
}

describe('openBotDeepLink', () => {
  it('returns home for a bare bot link', async () => {
    await expect(openBotDeepLink(makeLinkStore([]), { botId: 'bot-1' })).resolves.toEqual({
      kind: 'home',
      botId: 'bot-1'
    })
  })

  it('returns bot-session for a native ?session= link without conversation=', async () => {
    await expect(
      openBotDeepLink(makeLinkStore([]), { botId: 'bot-1', sessionId: 'sess-1' })
    ).resolves.toEqual({
      kind: 'bot-session',
      botId: 'bot-1',
      sessionId: 'sess-1'
    })
  })

  it('preserves local chat and paired-host home fallback for ?conversation= links', async () => {
    const store = makeLinkStore([
      {
        id: 'home-1',
        externalConversations: [
          {
            source: 'slack',
            externalId: 'C1/1700.1',
            sessionId: 'sess-local',
            agent: 'claude',
            paneKey: 'agent-session:sess-local',
            bot: { kind: 'bot', botId: 'bot-1' },
            createdAt: 1
          }
        ]
      }
    ])

    await expect(
      openBotDeepLink(store, {
        botId: 'bot-1',
        conversation: { source: 'slack', externalId: 'C1/1700.1' }
      })
    ).resolves.toEqual({
      kind: 'chat',
      workspaceId: 'folder:home-1',
      sessionId: 'sess-local'
    })

    await expect(
      openBotDeepLink(store, {
        botId: 'bot-1',
        conversation: { source: 'slack', externalId: 'C2/remote' }
      })
    ).resolves.toEqual({
      kind: 'home',
      botId: 'bot-1',
      conversation: { source: 'slack', externalId: 'C2/remote' }
    })
  })
})

describe('DeepLinkState with native bot session links', () => {
  it('accepts valid native session links, rejects empty session=, and preserves ?session= in drainArguments()', () => {
    const links = new DeepLinkState()
    expect(links.accepts('orca://bot/bot-1?session=sess-1')).toBe(true)
    expect(links.accepts('orca://bot/bot-1?session=')).toBe(false)

    expect(links.capture(['--flag', 'orca://bot/bot-1?session=sess-1'])).toBe(true)
    expect(links.drainArguments()).toEqual(['orca://bot/bot-1?session=sess-1'])
    expect(links.consumeBotLink()).toBeNull()
  })
})
