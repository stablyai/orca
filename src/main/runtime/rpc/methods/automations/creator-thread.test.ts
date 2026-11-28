import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted<{
  link: { key: { source: string; externalId: string }; place?: string } | null
  chatReads: number
}>(() => ({
  link: null,
  chatReads: 0
}))
vi.mock('../../../../bots/bot-session-tabs', () => ({ botOfSession: () => ({ id: 'b1' }) }))
vi.mock('../../../../external-conversations/external-conversation-chat', () => ({
  runtimeChatHost: () => undefined
}))
vi.mock('../../../../external-conversations/external-conversation-links', () => ({
  chatConversation: () => state.link
}))
vi.mock('../bots-chats', () => ({
  readBotChats: async () => {
    state.chatReads += 1
    return [{ id: 'thread-chat', self: true, home: false }]
  }
}))

import { creatorThreadOf } from './creator-thread'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these runtime members
const runtime = {
  getExternalConversationSeam: () => ({ conversationTurn: () => true }),
  requireStore: () => ({}),
  bots: {}
} as never

async function threadFor(link: typeof state.link, knownChat?: string) {
  state.link = link
  return creatorThreadOf(runtime, 'thread-chat', 'b1', knownChat)
}

describe('the thread an automation is made in', () => {
  it('is a Slack channel thread', async () => {
    expect(
      await threadFor({
        key: { source: 'slack', externalId: 'T1:C1:1795700000.000100' },
        place: '#design'
      })
    ).toEqual({
      source: 'slack',
      externalId: 'T1:C1:1795700000.000100',
      place: '#design',
      sessionId: 'thread-chat'
    })
  })

  it.each([
    ['a Slack DM', { source: 'slack', externalId: 'T1:D1:1795700000.000100' }],
    ['a Slack channel with no thread', { source: 'slack', externalId: 'T1:C1' }],
    ['a GitHub pull request', { source: 'github', externalId: 'acme/orca#12' }]
  ] as const)('is none for %s, which behaves as on main', async (_label, key) => {
    expect(await threadFor({ key })).toBeNull()
  })

  it("doesn't read the bot's chats again for a chat already looked up", async () => {
    state.chatReads = 0
    await threadFor(
      { key: { source: 'slack', externalId: 'T1:C1:1795700000.000100' } },
      'thread-chat'
    )
    expect(state.chatReads).toBe(0)
  })
})
