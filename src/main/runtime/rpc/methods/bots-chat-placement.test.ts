import { describe, expect, it, vi } from 'vitest'
import {
  buildBotChatTree,
  type BotChatHostFacts
} from '../../../../shared/bots/bot-chat-tree-model'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { botChatTreeForViewer } from '../../../bots/bot-chat-tree-viewer'
import type * as ChatTreeHost from '../../../bots/bot-chat-tree-host'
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

vi.mock('../../../bots/bot-chat-tree-host', async (actual) => ({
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
  let placements: NonNullable<Bot['workspaceChatPlacements']> = []
  const placeWorkspaceChat = vi.fn(
    async (_botId: string, instanceId: string, chatId: string | null) => {
      const previousChatId =
        placements.find((entry) => entry.instanceId === instanceId)?.chatId ?? null
      placements = chatId === null ? [] : [{ instanceId, chatId }]
      return { placements, previousChatId, changed: true }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the placement handler reads only this runtime subset.
  const rpc = {
    pairedDeviceId: 'desktop',
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [bot],
        chatPlacements: {
          read: async () => placements,
          place: placeWorkspaceChat
        }
      },
      requireStore: () => ({
        getWorktreeMeta: (id: string) => (id === 'wt' ? { instanceId: 'instance' } : undefined)
      }),
      lookAround: { botOfLook: () => null }
    }
  } as unknown as Parameters<typeof BOT_CHATS_PLACE_METHOD.handler>[1]
  return { rpc, placeWorkspaceChat }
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
    const { rpc, placeWorkspaceChat } = context(BOT)

    await expect(call(rpc, { worktreeId: 'other', chatId: 'project' })).rejects.toThrow(
      'worktree under this bot'
    )
    await expect(call(rpc, { chatId: 'closed' })).rejects.toThrow('Choose an open chat')
    await expect(call(rpc, { chatId: 'another-bots-chat' })).rejects.toThrow('Choose an open chat')
    expect(placeWorkspaceChat).not.toHaveBeenCalled()
  })

  it('resolves a clear successor to its root, inspects without writing, and auto resets', async () => {
    installParts()
    const { rpc, placeWorkspaceChat } = context(BOT)

    await expect(call(rpc, { chatId: 'chat:successor' })).resolves.toEqual({
      bot: BOT.name,
      worktreeId: 'wt',
      previousChatId: null,
      chatId: 'project',
      active: true
    })
    expect(placeWorkspaceChat).toHaveBeenLastCalledWith(BOT.id, 'instance', 'project')

    const inspected = await call(rpc, {})
    expect(inspected).toEqual({ bot: BOT.name, worktreeId: 'wt', chatId: 'project', active: true })
    expect(PARTS.selection?.placements).toEqual([{ instanceId: 'instance', chatId: 'project' }])
    expect(PARTS.selection?.instanceOf('wt')).toBe('instance')
    expect(placeWorkspaceChat).toHaveBeenCalledTimes(1)

    await expect(call(rpc, { chatId: 'auto' })).resolves.toMatchObject({
      previousChatId: 'project',
      chatId: null,
      active: false
    })
    expect(placeWorkspaceChat).toHaveBeenLastCalledWith(BOT.id, 'instance', null)
  })

  it('accepts only teammate placeholders retained by the owner projection', async () => {
    installParts(true)
    const placeholder = PLACEHOLDER
    expect(
      botChatTreeForViewer(PARTS.current!.tree, { person: 'owner', bot: BOT }, { page: false })
        .chats
    ).not.toEqual(expect.arrayContaining([expect.objectContaining({ chatId: placeholder })]))
    const { rpc, placeWorkspaceChat } = context(BOT)

    await expect(call(rpc, { chatId: placeholder })).rejects.toThrow('Choose an open chat')
    expect(placeWorkspaceChat).not.toHaveBeenCalled()

    PARTS.current!.tree.chats.find(({ chatId }) => chatId === placeholder)!.runningTotal = 1
    expect(
      botChatTreeForViewer(PARTS.current!.tree, { person: 'owner', bot: BOT }, { page: false })
        .chats
    ).toEqual(expect.arrayContaining([expect.objectContaining({ chatId: placeholder })]))
    await expect(call(rpc, { chatId: placeholder })).resolves.toMatchObject({
      chatId: placeholder,
      active: true
    })
    expect(placeWorkspaceChat).toHaveBeenCalledWith(BOT.id, 'instance', placeholder)
  })
})
