import { afterEach, describe, expect, it } from 'vitest'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  botEffectivePermissionMode,
  claimingNewBotChat,
  findReusableEmptyBotChat
} from './bot-start-options'

/** A chat host that only answers which conversations it has. */
function installChatHost(getConversation: (chatId: string) => unknown): void {
  const host: unknown = { deps: { store: { getConversation } } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the code under test reads only deps.store.getConversation from the host.
  setStructuredAgentSessionHost(host as StructuredAgentSessionHost)
}

describe('findReusableEmptyBotChat permissionMode matching', () => {
  it('never reuses a broader-access empty chat, only the expected mode or Ask after the Auto fallback', () => {
    const store = {
      getRecord: (id: string) =>
        id === 'empty-ask'
          ? { provider: 'claude', permissionMode: 'ask' }
          : { provider: 'claude', permissionMode: 'full-access' }
    }
    const tabbed = new Set(['empty-ask', 'empty-full'])
    const reuse = (
      chatIds: readonly string[],
      permissionMode: AgentChatPermissionMode | undefined,
      agentPermissionDefault: AgentChatPermissionMode = 'ask',
      fellBackToAsk = false
    ) =>
      findReusableEmptyBotChat(
        chatIds.map((chatId) => ({ chatId, empty: true })),
        tabbed,
        store,
        { agent: 'claude', permissionMode },
        () => true,
        {
          launchOptions: () => ({}),
          permissionMode: (bot) => botEffectivePermissionMode({ agentPermissionDefault }, bot),
          fellBackToAsk: () => fellBackToAsk
        }
      )

    // The broader chat comes first, so only the mode check keeps an Ask/Auto bot off it.
    const fullFirst = ['empty-full', 'empty-ask']
    expect(reuse(fullFirst, 'full-access')).toBe('empty-full')
    expect(reuse(fullFirst, 'auto', 'ask', true)).toBe('empty-ask')
    expect(reuse(fullFirst, 'auto')).toBeNull()
    expect(reuse(['empty-ask'], undefined, 'auto')).toBeNull()
    expect(reuse(fullFirst, 'ask')).toBe('empty-ask')
    expect(reuse(fullFirst, undefined)).toBe('empty-ask')
    expect(reuse(['empty-full'], 'auto')).toBeNull()
    expect(reuse(['empty-full'], 'ask')).toBeNull()
    expect(reuse(['empty-ask'], undefined, 'full-access')).toBeNull()
  })

  it('skips a chat whose first turn landed after the chat list was read', () => {
    const conversation = (chatId: string) => ({
      lastTurn: chatId === 'now-active' ? { id: 't1' } : undefined,
      providerHandleChain: [],
      conversationName: undefined,
      forkedFrom: undefined
    })
    installChatHost(conversation)
    try {
      const pick = (chatIds: string[]) =>
        findReusableEmptyBotChat(
          // Both rows still say empty, as the list read before the tab lookup did.
          chatIds.map((chatId) => ({ chatId, empty: true })),
          new Set(chatIds),
          { getRecord: () => ({ provider: 'claude' }) },
          { agent: 'claude', permissionMode: undefined },
          () => true,
          { launchOptions: () => ({}), permissionMode: () => undefined, fellBackToAsk: () => false }
        )
      expect(pick(['now-active', 'still-empty'])).toBe('still-empty')
      expect(pick(['now-active'])).toBeNull()
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })
})

describe('claims of alwaysNew starts', () => {
  const chats = new Map<string, { lastTurn?: { id: string }; providerHandleChain: string[] }>()
  const hostWithChats = () => installChatHost((chatId) => chats.get(chatId))
  const persist = (chatId: string) => async () => {
    chats.set(chatId, { providerHandleChain: [] })
  }
  // Rows still say empty, so only the claim can keep an empty chat from a plain start.
  const reusable = (chatId: string) =>
    findReusableEmptyBotChat(
      [{ chatId, empty: true }],
      new Set([chatId]),
      { getRecord: () => ({ provider: 'claude' }) },
      { agent: 'claude', permissionMode: undefined },
      () => true,
      { launchOptions: () => ({}), permissionMode: () => undefined, fellBackToAsk: () => false }
    ) === chatId

  afterEach(() => {
    chats.clear()
    setStructuredAgentSessionHost(null)
  })

  it('keeps every empty chat claimed, however many starts follow', async () => {
    hostWithChats()
    await claimingNewBotChat('bot', 'first', true, persist('first'))
    for (let i = 0; i < 600; i++) {
      await claimingNewBotChat('bot', `later-${i}`, true, persist(`later-${i}`))
    }
    expect(reusable('first')).toBe(false)
  })

  it('keeps a claim while its chat is still being created', async () => {
    hostWithChats()
    let finish = () => {}
    const creating = claimingNewBotChat(
      'bot',
      'creating',
      true,
      () => new Promise<void>((resolve) => (finish = resolve))
    )
    await claimingNewBotChat('bot', 'beside', true, persist('beside'))
    await persist('creating')()
    expect(reusable('creating')).toBe(false)
    finish()
    await creating
    expect(reusable('creating')).toBe(false)
  })

  it('releases the claim of a start that fails after its chat was saved', async () => {
    hostWithChats()
    const failed = claimingNewBotChat('bot', 'failed', true, async () => {
      await persist('failed')()
      throw new Error('undelivered')
    })
    await expect(failed).rejects.toThrow('undelivered')
    expect(reusable('failed')).toBe(true)
  })

  it('releases claims of chats with a turn or no record at the next start', async () => {
    hostWithChats()
    await claimingNewBotChat('bot', 'answered', true, persist('answered'))
    await claimingNewBotChat('bot', 'deleted', true, persist('deleted'))
    chats.set('answered', { lastTurn: { id: 't1' }, providerHandleChain: [] })
    chats.delete('deleted')
    await claimingNewBotChat('bot', 'next', true, persist('next'))
    // Empty again only here, to see the claims themselves.
    await persist('answered')()
    await persist('deleted')()
    expect(reusable('answered')).toBe(true)
    expect(reusable('deleted')).toBe(true)
    expect(reusable('next')).toBe(false)
  })
})
