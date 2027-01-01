import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionMode } from '../../../shared/agent-launch/permissions/agent-chat-permission-values'
import { botEffectivePermissionMode, findReusableEmptyBotChat } from './bot-start-options'

describe('botEffectivePermissionMode', () => {
  it("keeps Don't ask on Claude and falls back to Ask on an agent without it", () => {
    expect(botEffectivePermissionMode(null, { agent: 'claude', permissionMode: 'dont-ask' })).toBe(
      'dont-ask'
    )
    expect(botEffectivePermissionMode(null, { agent: 'codex', permissionMode: 'dont-ask' })).toBe(
      'ask'
    )
    expect(
      botEffectivePermissionMode(
        { agentPermissionDefault: 'dont-ask' },
        { agent: 'claude', permissionMode: undefined }
      )
    ).toBe('dont-ask')
    expect(
      botEffectivePermissionMode(
        { agentPermissionDefault: 'dont-ask' },
        { agent: 'codex', permissionMode: undefined }
      )
    ).toBe('ask')
  })
})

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

  it("never reuses an empty Ask chat for a Don't ask bot, and only reuses Don't ask for it", () => {
    const modes: Record<string, AgentChatPermissionMode> = {
      'empty-ask': 'ask',
      'empty-dont-ask': 'dont-ask'
    }
    const store = {
      getRecord: (id: string) =>
        id === 'empty-codex-ask'
          ? { provider: 'codex', permissionMode: 'ask' }
          : id in modes
            ? { provider: 'claude', permissionMode: modes[id] }
            : null
    }
    const tabbed = new Set([...Object.keys(modes), 'empty-codex-ask'])
    const reuse = (
      chatIds: readonly string[],
      agent: 'claude' | 'codex',
      permissionMode: AgentChatPermissionMode | undefined
    ) =>
      findReusableEmptyBotChat(
        chatIds.map((chatId) => ({ chatId, empty: true })),
        tabbed,
        store,
        { agent, permissionMode },
        () => true,
        {
          launchOptions: () => ({}),
          permissionMode: (bot) =>
            botEffectivePermissionMode({ agentPermissionDefault: 'ask' }, bot)
        }
      )

    expect(reuse(['empty-dont-ask', 'empty-ask'], 'claude', 'dont-ask')).toBe('empty-dont-ask')
    expect(reuse(['empty-ask'], 'claude', 'dont-ask')).toBeNull()
    expect(reuse(['empty-ask'], 'claude', 'ask')).toBe('empty-ask')
    expect(reuse(['empty-dont-ask'], 'claude', 'ask')).toBeNull()
    // Codex cannot run Don't ask, so its effective mode is Ask.
    expect(reuse(['empty-codex-ask'], 'codex', 'dont-ask')).toBe('empty-codex-ask')
  })
})
