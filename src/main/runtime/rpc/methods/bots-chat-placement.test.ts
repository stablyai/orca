import { describe, expect, it, vi } from 'vitest'
import {
  buildBotChatTree,
  type BotChatHostFacts
} from '../../../../shared/bots/bot-chat-tree-model'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type * as ChatTreeHost from '../../../bots/bot-chat-tree-shared'
import { BOT_CHATS_PLACE_METHOD } from './bots-chat-placement'

const BOT = makeTestBot()
const PLACEHOLDER = 'no-home:alice'
const PARTS = vi.hoisted(
  (): {
    current: ChatTreeHost.BotChatTreeParts | null
    selection: Parameters<typeof ChatTreeHost.readSharedBotChatTreeParts>[2] | undefined
  } => ({
    current: null,
    selection: undefined
  })
)

vi.mock('../../../bots/bot-chat-tree-shared', async (actual) => ({
  ...(await actual<typeof ChatTreeHost>()),
  readSharedBotChatTreeParts: async (
    _runtime: unknown,
    _read: unknown,
    selection: Parameters<typeof ChatTreeHost.readSharedBotChatTreeParts>[2]
  ) => {
    PARTS.selection = selection
    return PARTS.current!
  }
}))

function chat(chatId: string, fields: Partial<BotChatHostFacts> = {}): BotChatHostFacts {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    ...fields
  }
}

function installParts(placeholder = false) {
  BOT.workspaceChatPlacements = {}
  PARTS.selection = undefined
  const tree = buildBotChatTree({
    chats: [
      chat('home', { origin: 'home', whoseHome: 'owner' }),
      chat('project', { tab: false }),
      chat('closed', { closed: true }),
      ...(placeholder ? [chat(PLACEHOLDER, { whoseHome: { accountId: 'alice' } })] : [])
    ],
    placed: [],
    workers: new Map()
  })
  PARTS.current = {
    tree,
    handedWorkspaces: new Set(['wt']),
    placed: [],
    workerChats: [],
    rootOf: (id) => (id === 'successor' ? 'project' : id)
  }
}

function context(bot: Bot) {
  const update = vi.fn(
    async (_botId: string, edit: (current: Bot) => Partial<Bot> | null): Promise<Bot> => {
      Object.assign(bot, edit(bot))
      return bot
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the placement handler reads only this runtime subset.
  const rpc = {
    pairedDeviceId: 'desktop',
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [bot], update },
      requireStore: () => ({
        getWorktreeMeta: (id: string) => (id === 'wt' ? { instanceId: 'instance' } : undefined)
      }),
      lookAround: { botOfLook: () => null }
    }
  } as unknown as Parameters<typeof BOT_CHATS_PLACE_METHOD.handler>[1]
  return { rpc, update }
}

function call(
  rpc: Parameters<typeof BOT_CHATS_PLACE_METHOD.handler>[1],
  params: { worktreeId?: string; chatId?: string }
) {
  return BOT_CHATS_PLACE_METHOD.handler(
    BOT_CHATS_PLACE_METHOD.params.parse({ bot: BOT.name, worktreeId: 'wt', ...params }),
    rpc
  )
}

describe('bots.chats.place', () => {
  it('requires a worktree already handed to this Bot and an open chat from its tree', async () => {
    installParts()
    const { rpc, update } = context(BOT)

    await expect(call(rpc, { worktreeId: 'other', chatId: 'project' })).rejects.toThrow(
      'already handed'
    )
    await expect(call(rpc, { chatId: 'closed' })).rejects.toThrow('visible open chat')
    await expect(call(rpc, { chatId: 'another-bots-chat' })).rejects.toThrow('visible open chat')
    expect(update).not.toHaveBeenCalled()
  })

  it('resolves a clear successor to its root, inspects without writing, and auto resets', async () => {
    installParts()
    const { rpc, update } = context(BOT)

    await expect(call(rpc, { chatId: 'chat:successor' })).resolves.toEqual({
      bot: BOT.name,
      worktreeId: 'wt',
      previousChatId: null,
      chatId: 'project',
      active: true
    })
    expect(BOT.workspaceChatPlacements).toEqual({ instance: 'project' })

    const inspected = await call(rpc, {})
    expect(inspected).toEqual({ bot: BOT.name, worktreeId: 'wt', chatId: 'project', active: true })
    expect(PARTS.selection?.placements).toEqual({ instance: 'project' })
    expect(PARTS.selection?.instanceOf('wt')).toBe('instance')
    expect(update).toHaveBeenCalledTimes(1)

    await expect(call(rpc, { chatId: 'auto' })).resolves.toMatchObject({
      previousChatId: 'project',
      chatId: null,
      active: false
    })
    expect(BOT.workspaceChatPlacements).toEqual({})
  })

  it('accepts only teammate placeholders retained by the owner projection', async () => {
    installParts(true)
    const { rpc, update } = context(BOT)

    await expect(call(rpc, { chatId: PLACEHOLDER })).rejects.toThrow('visible open chat')
    expect(update).not.toHaveBeenCalled()

    PARTS.current!.tree.chats.find(({ chatId }) => chatId === PLACEHOLDER)!.runningTotal = 1
    await expect(call(rpc, { chatId: PLACEHOLDER })).resolves.toMatchObject({
      chatId: PLACEHOLDER,
      active: true
    })
    expect(BOT.workspaceChatPlacements).toEqual({ instance: PLACEHOLDER })
  })
})
