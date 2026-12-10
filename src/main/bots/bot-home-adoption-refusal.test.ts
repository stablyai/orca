import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import type { BotChatHost } from './bot-chat-session'
import { adoptionRefusal } from './bot-home-lifecycle'

const HOME = randomUUID()
const PLAIN = randomUUID()
const TEAM_HOME = randomUUID()
const GROUP = 'bot-group-member-1'

function rig(overrides: { linked?: boolean; otherPerson?: boolean } = {}) {
  const revision = {}
  const records = [HOME, PLAIN, TEAM_HOME].map((sessionId) => ({
    sessionId,
    provider: 'codex',
    location: { workspaceId: 'folder:home' },
    conversationName: 'Chat'
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoptionRefusal reads only these host reads.
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.find((r) => r.sessionId === id) ?? null,
        listConversations: () => records,
        listRecords: () => records,
        lineageRevision: () => revision
      }
    },
    isSessionTabVisible: () => true
  } as unknown as BotChatHost
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoptionRefusal reads chatSessionId, shares, agent and folderWorkspaceId.
  const bot = {
    id: 'bot-1',
    agent: 'codex',
    folderWorkspaceId: 'home',
    chatSessionId: HOME,
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: 'acct-1',
        homeSessionId: TEAM_HOME,
        addedAt: 1
      }
    ]
  } as Bot
  const deps = {
    isThreadLinked: () => overrides.linked === true,
    homeOfChat: (_b: Bot, sessionId: string): BotHomeOf =>
      overrides.otherPerson && sessionId === PLAIN ? { accountId: 'acct-1' } : 'owner'
  }
  return { host, bot, deps }
}

describe('a chat that cannot become the owner Home', () => {
  it('refuses another Home root', () => {
    const { host, bot, deps } = rig()
    expect(adoptionRefusal(host, bot, 'owner', HOME, TEAM_HOME, deps)).toBe('already-home')
  })

  it('refuses another person’s chat', () => {
    const { host, bot, deps } = rig({ otherPerson: true })
    expect(adoptionRefusal(host, bot, 'owner', HOME, PLAIN, deps)).toBe('other-person')
  })

  it('refuses a thread-linked chat', () => {
    const { host, bot, deps } = rig({ linked: true })
    expect(adoptionRefusal(host, bot, 'owner', HOME, PLAIN, deps)).toBe('thread-linked')
  })

  it('refuses a group member chat', () => {
    const { host, bot, deps } = rig()
    expect(adoptionRefusal(host, bot, 'owner', HOME, GROUP, deps)).toBe('group-chat')
  })

  it('accepts a plain chat on the bot’s own agent', () => {
    const { host, bot, deps } = rig()
    expect(adoptionRefusal(host, bot, 'owner', HOME, PLAIN, deps)).toBeNull()
  })
})
