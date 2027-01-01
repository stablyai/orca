import { startBotSession } from './bot-chat-session'
import { makeTestBot } from '../core/bot.test-fixture'
import { describe, expect, it } from 'vitest'
import type { AgentChatPermissionMode } from '../../../shared/agent-launch/permissions/agent-chat-permission-values'
import {
  botEffectivePermissionMode,
  botSessionAgent,
  botStartOptions,
  findReusableEmptyBotChat
} from './bot-start-options'

const settings = {
  agentLaunchChoices: { claude: { model: 'opus' } },
  agentCopies: [
    { id: 'claude.haiku', name: 'Haiku', agent: 'claude' as const, choices: { model: 'haiku' } }
  ]
}

describe('background work of a bot that runs as an agent copy', () => {
  it('does not reuse a chat under a different copy account with the same model', () => {
    const ids = ['base', 'other', 'same']
    const selected = findReusableEmptyBotChat(
      ids.map((chatId) => ({ chatId, empty: true })),
      new Set(ids),
      {
        getRecord: (id) => ({
          provider: 'claude',
          agentCopy: id === 'base' ? undefined : `claude.${id}`
        })
      },
      { agent: 'claude', agentCopy: 'claude.same' },
      () => true,
      { launchOptions: () => ({}), permissionMode: () => undefined, fellBackToAsk: () => false }
    )
    expect(selected).toBe('same')
  })

  it("starts on the copy's own model, and a model set on the bot still wins", () => {
    const read = () => settings
    const copy = { agent: 'claude' as const, agentCopy: 'claude.haiku' }
    expect(botStartOptions(read, copy, true).model).toBe('haiku')
    expect(botStartOptions(read, { agent: 'claude' }, true).model).toBe('opus')
    expect(botStartOptions(read, { ...copy, launch: { model: 'sonnet' } }, true).model).toBe(
      'sonnet'
    )
  })
})

describe('a bot on a copy beside a bot on a custom agent', () => {
  const custom = { agent: 'claude-acp' }

  it('starts each on its own agent, and only the copy takes the saved copy setup', () => {
    const read = () => settings
    expect(botSessionAgent({ agent: 'claude', agentCopy: 'claude.haiku' })).toEqual({
      agent: 'claude',
      agentCopy: 'claude.haiku'
    })
    expect(botSessionAgent(custom)).toEqual(custom)
    expect(botStartOptions(read, custom, true)).toEqual({})
  })

  it("never reuses the copy's empty chat for the custom agent, or the other way round", () => {
    const records = {
      copy: { provider: 'claude', agentCopy: 'claude.haiku' },
      custom: { provider: 'claude-acp' }
    }
    const reuse = (bot: { agent: string; agentCopy?: string }) =>
      findReusableEmptyBotChat(
        [
          { chatId: 'copy', empty: true },
          { chatId: 'custom', empty: true }
        ],
        new Set(['copy', 'custom']),
        { getRecord: (id) => (id === 'copy' ? records.copy : records.custom) },
        bot,
        () => true,
        { launchOptions: () => ({}), permissionMode: () => undefined, fellBackToAsk: () => false }
      )
    expect(reuse(custom)).toBe('custom')
    expect(reuse({ agent: 'claude', agentCopy: 'claude.haiku' })).toBe('copy')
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
})

it('refuses a new bot conversation before recording whom it acts for when its copy is off', async () => {
  const bot = makeTestBot({ agent: 'claude', agentCopy: 'claude.off' })
  const saved = { agentCopies: [{ id: 'claude.off', name: 'Off', disabled: true }] }
  const stamped: string[] = []
  const botConversationActsFor = { recordBotConversationActsFor: (id: string) => stamped.push(id) }
  const parts = {
    host: { requireStore: () => ({ getSettings: () => saved }) },
    orchestration: { getOrchestrationDb: () => ({ botConversationActsFor }) }
  }
  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no chat host is needed to refuse a start.
    startBotSession({ parts } as never, bot, { background: true, actsFor: { actsFor: [] } })
  ).rejects.toThrow('This agent copy is turned off.')
  expect(stamped).toEqual([])
})
