import { describe, expect, it } from 'vitest'
import { botEffectivePermissionMode, findReusableEmptyBotChat } from './bot-start-options'

describe('findReusableEmptyBotChat permissionMode matching (#73013)', () => {
  it('reuses an empty bot chat only when its permissionMode matches the effective mode', () => {
    const bot = { agent: 'claude' as const, permissionMode: 'auto' as const }
    const store = {
      getRecord: (id: string) =>
        id === 'empty-ask'
          ? { provider: 'claude', permissionMode: 'ask' }
          : { provider: 'claude', permissionMode: 'auto' }
    }
    const tabbed = new Set(['empty-ask', 'empty-auto'])

    expect(
      findReusableEmptyBotChat(
        [{ chatId: 'empty-ask', empty: true }],
        tabbed,
        store,
        bot,
        () => true
      )
    ).toBeNull()

    expect(
      findReusableEmptyBotChat(
        [
          { chatId: 'empty-ask', empty: true },
          { chatId: 'empty-auto', empty: true }
        ],
        tabbed,
        store,
        bot,
        () => true
      )
    ).toBe('empty-auto')

    const defaultBot = { agent: 'claude' as const }
    expect(
      findReusableEmptyBotChat(
        [{ chatId: 'empty-ask', empty: true }],
        tabbed,
        store,
        defaultBot,
        () => true,
        undefined,
        (entry) => botEffectivePermissionMode({ agentPermissionDefault: 'full-access' }, entry)
      )
    ).toBeNull()
  })
})
