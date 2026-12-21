import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionMode } from '../../shared/agent-launch/permissions/agent-chat-permission-values'
import { botEffectivePermissionMode, findReusableEmptyBotChat } from './bot-start-options'

describe('findReusableEmptyBotChat permissionMode matching', () => {
  it('never reuses a broader-access empty chat, only the expected mode or Ask after the Auto fallback', () => {
    const store = {
      getRecord: (id: string) => ({
        provider: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/test/claude' },
        permissionMode: id === 'empty-ask' ? 'ask' : 'full-access'
      })
    }
    const tabbed = new Set(['empty-ask', 'empty-full'])
    const reuse = (
      chatIds: readonly string[],
      permissionMode: AgentChatPermissionMode | undefined,
      agentPermissionDefault: AgentChatPermissionMode = 'ask'
    ) =>
      findReusableEmptyBotChat(
        chatIds.map((chatId) => ({ chatId, empty: true })),
        tabbed,
        store,
        { agent: 'claude', permissionMode },
        () => true,
        {
          launchOptions: () => ({}),
          permissionMode: (bot) => botEffectivePermissionMode({ agentPermissionDefault }, bot)
        }
      )

    // The broader chat comes first, so only the mode check keeps an Ask/Auto bot off it.
    const fullFirst = ['empty-full', 'empty-ask']
    expect(reuse(fullFirst, 'full-access')).toBe('empty-full')
    expect(reuse(fullFirst, 'auto')).toBe('empty-ask')
    expect(reuse(fullFirst, 'ask')).toBe('empty-ask')
    expect(reuse(fullFirst, undefined)).toBe('empty-ask')
    expect(reuse(['empty-full'], 'auto')).toBeNull()
    expect(reuse(['empty-full'], 'ask')).toBeNull()
    expect(reuse(['empty-ask'], undefined, 'full-access')).toBeNull()
  })
})
