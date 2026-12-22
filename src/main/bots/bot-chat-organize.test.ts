// Who may pin which chat, where a pin is kept (the /clear root), who sees it, and what removes it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotShareDevice } from '../runtime/rpc/server/pairing/bot-share-device-store'
import { botShareCallerScopeOf } from '../runtime/rpc/server/pairing/device-principal'
import type { RpcContext, RpcMethod } from '../runtime/rpc/core'
import { BOT_CHATS_ORGANIZE_METHOD } from '../runtime/rpc/methods/bots-chats-organize'
import { cleanupDeletedBotOrchestration } from '../runtime/rpc/methods/bots-delete-cleanup'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import { setBotChatPin, type BotChatPinHost } from './bot-chat-organize'
import type { BotChatBaseChat } from './bot-chat-tree-base'
import { botChatTreeForViewer } from './bot-chat-tree-viewer'
import { admitTeammateCall } from './team-share/teammate-call-admission'
import { asRuntime, asStub, makeBot, testChatId } from './bot-finished-chat-close.test-fixture'

const ROOT = testChatId(10)
const CLEARED = testChatId(11)
const bot = makeBot(testChatId(1))

const baseChat = (chatId: string, facts: Partial<BotChatBaseChat> = {}): BotChatBaseChat => ({
  chatId,
  origin: 'side',
  lastActiveAt: 1,
  closed: false,
  home: false,
  title: 'Fix the build',
  paneKey: `pane:${chatId}`,
  empty: false,
  ...facts
})

describe('bot chat pins', () => {
  let db: OrchestrationDb | undefined
  let tmpDir: string | undefined

  afterEach(() => {
    db?.close()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    db = tmpDir = undefined
  })

  function openDb(): OrchestrationDb {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-chat-pins-'))
    return (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
  }

  /** A host whose base lists `chats`, ROOT continuing in CLEARED after a /clear. */
  function pinHost(d: OrchestrationDb, chats: BotChatBaseChat[]): BotChatPinHost {
    const build = {
      chats: new Map(chats.map((chat) => [chat.chatId, chat])),
      rootOf: (id: string) => (id === CLEARED ? ROOT : id)
    }
    return asStub<BotChatPinHost>({
      db: () => d,
      sessionRecords: async () => null,
      externalConversations: () => [],
      automations: () => [],
      automationRuns: () => new Map(),
      index: { base: () => build },
      now: () => 5
    })
  }

  it('refuses Home, closed, empty and unknown chats, and writes nothing for them', async () => {
    const d = openDb()
    const host = pinHost(d, [
      baseChat(testChatId(1), { home: true, origin: 'home', whoseHome: 'owner' }),
      baseChat(testChatId(2), { whoseHome: { accountId: 'acct-2' } }),
      baseChat(testChatId(3), { closed: true }),
      baseChat(testChatId(4), { empty: true })
    ])
    for (const chatId of [1, 2, 3, 4, 5].map(testChatId)) {
      await expect(setBotChatPin(host, bot, chatId, true)).rejects.toThrow()
    }
    await expect(setBotChatPin(host, bot, 'run:automation-run-1', true)).rejects.toThrow()
    expect(d.listPinnedBotChats(bot.id)).toEqual(new Set())
  })

  it('keeps a pin by the /clear root, whichever session names the chat', async () => {
    const d = openDb()
    const host = pinHost(d, [baseChat(ROOT)])
    expect(await setBotChatPin(host, bot, CLEARED, true)).toEqual({ chatId: ROOT, pinned: true })
    expect(d.listPinnedBotChats(bot.id)).toEqual(new Set([ROOT]))
    expect(d.isBotChatPinned(bot.id, [CLEARED])).toBe(false)
    expect(d.isBotChatPinned(bot.id, [ROOT, CLEARED])).toBe(true)

    expect(await setBotChatPin(host, bot, CLEARED, false)).toEqual({ chatId: ROOT, pinned: false })
    expect(d.db.prepare('SELECT COUNT(*) AS n FROM bot_chat_placements').get()).toEqual({ n: 0 })
  })

  it('removes a deleted bot’s pins and keeps them through an orchestration reset', async () => {
    const d = openDb()
    d.setBotChatPinned(bot.id, ROOT, true, 1)
    d.setBotChatPinned('other-bot', testChatId(20), true, 1)

    d.resetAll()
    expect(d.listPinnedBotChats(bot.id)).toEqual(new Set([ROOT]))

    await cleanupDeletedBotOrchestration(
      asRuntime({ getExistingOrchestrationDb: () => d, getOrchestrationDb: () => d }),
      bot.id,
      [ROOT]
    )
    expect(d.listPinnedBotChats(bot.id)).toEqual(new Set())
    expect(d.listPinnedBotChats('other-bot')).toEqual(new Set([testChatId(20)]))
  })

  it('keeps pins from teammates: their tree has none and their call is refused', async () => {
    const chat: BotChatTreeChat = {
      chatId: ROOT,
      title: 'Fix the build',
      origin: 'side',
      live: 'idle',
      lastActiveAt: 1,
      unread: false,
      closed: false,
      pinned: true,
      empty: true,
      running: [],
      runningTotal: 0,
      finished: [],
      finishedTotal: 0,
      failedTotal: 0
    }
    const tree = { chats: [chat], workspaceChats: {} }
    const rowOf = (person: 'owner' | { accountId: string }) =>
      botChatTreeForViewer(tree, { bot: {}, person }, { page: false }).chats.find(
        (row) => row.chatId === ROOT
      )
    expect(rowOf('owner')).toMatchObject({ pinned: true, empty: true })
    const theirs = rowOf({ accountId: 'acct-2' })
    expect(theirs && 'pinned' in theirs).toBe(false)
    expect(theirs && 'empty' in theirs).toBe(false)

    const device = asStub<BotShareDevice>({ botId: bot.id, accountId: 'acct-2', name: 'Alice' })
    const scope = botShareCallerScopeOf(device, [BOTS_SHARE_WORKSPACES_CAPABILITY])
    const answer = await admitTeammateCall(
      asStub<RpcContext>({ runtime: {}, callerScope: scope }),
      scope,
      {
        method: asStub<RpcMethod>(BOT_CHATS_ORGANIZE_METHOD),
        params: { op: 'pin', botId: bot.id, chatId: ROOT, pinned: true }
      }
    )
    expect(answer).toEqual({ refusal: 'method_not_found' })
  })
})
