import { describe, expect, it } from 'vitest'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  botEffectivePermissionMode,
  findReusableEmptyBotChat,
  withBotHomePermissionSeedOptions
} from './bot-start-options'

describe('bot permission mode reuse and bot-home seed options (#73013)', () => {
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

  it('overrides permissionMode seed options for pinned bot home workspaces only', () => {
    const bots = [
      { folderWorkspaceId: 'bot-home-pinned', permissionMode: 'auto' as const },
      { folderWorkspaceId: 'bot-home-default' }
    ]
    const base = { model: 'claude-sonnet-4', [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask' }

    expect(
      withBotHomePermissionSeedOptions(bots, 'id:folder:bot-home-pinned', 'claude', base)
    ).toEqual({
      model: 'claude-sonnet-4',
      [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'auto'
    })
    expect(withBotHomePermissionSeedOptions(bots, 'folder:bot-home-pinned', 'grok', base)).toEqual({
      model: 'claude-sonnet-4',
      [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask'
    })
    expect(
      withBotHomePermissionSeedOptions(bots, 'id:folder:bot-home-default', 'claude', base)
    ).toBe(base)
    expect(withBotHomePermissionSeedOptions(bots, 'id:repo-1::/ws', 'claude', base)).toBe(base)
  })
})
