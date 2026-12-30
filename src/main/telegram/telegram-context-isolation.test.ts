import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BotSchema, type Bot } from '#shared/bot-types'
import { connectorMessageShownText } from '#shared/connector-asker-prompt'
import type {
  ConversationChat,
  ConversationChatHost
} from '../external-conversations/external-conversation-chat'
import {
  ChatDeliveries,
  type LinkableChat
} from '../external-conversations/external-conversation-chat-delivery'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  ConnectorMessage,
  ConnectorStartInput,
  ConversationKey
} from '../external-conversations/external-conversation-types'
import { readTestJournalItems } from '../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge, type TelegramBridgeDeps } from './telegram-bridge'
import { noteDmPost, pendingDmPosts, type DmPostWrite } from './telegram-dm-posts'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const FAKE_TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000
const CRED: TelegramBotCredential = {
  telegramBotId: '100001001',
  botToken: FAKE_TOKEN,
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

function makeBot(members: Bot['members'] = []): Bot {
  return BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members,
    slack: null,
    linear: null,
    github: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

describe('Telegram group and topic context isolation', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []
  const rigs: QueuedMessageTestRig[] = []

  afterEach(async () => {
    while (rigs.length > 0) {
      await rigs.pop()!.dispose()
    }
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createJournalBackedHarness(members: Bot['members'] = []) {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-context-isolation-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const bot = makeBot(members)
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => FIXED_NOW_MS
    })
    const rig = await createQueuedMessageTestRig()
    rigs.push(rig)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real StructuredAgentSessionHost is what ConversationChatHost provides at runtime
    const chat = rig.host as unknown as ConversationChat
    const chats: ConversationChatHost = {
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    }
    const deliveries = new ChatDeliveries(vi.fn())
    const linkable: LinkableChat = {
      worktreeId: 'ws-scout',
      sessionId: HOST_TEST_SESSION,
      agent: 'codex',
      bot: { kind: 'bot', botId: bot.id }
    }
    const linked = new Set<string>()
    const signal = new AbortController().signal
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'send' | 'start' | 'linkedChat'> & {
      receipts: { known: () => boolean }
    } = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: (key) =>
        linked.has(key.externalId)
          ? { sessionId: HOST_TEST_SESSION, worktreeId: 'ws-scout' }
          : null,
      start: async (_h, key: ConversationKey, deliveryId: string, input: ConnectorStartInput) => {
        const initial = await deliveries.deliver(chats, key, linkable, {
          text: input.prompt,
          asker: input.asker,
          reply: input.reply,
          images: input.images,
          deliveryId,
          signal
        })
        if (initial.outcome === 'accepted') {
          linked.add(key.externalId)
        }
        return { conversation: key, initial }
      },
      send: async (_h, key: ConversationKey, deliveryId: string, msg: ConnectorMessage) =>
        deliveries.deliver(chats, key, linkable, { ...msg, deliveryId, signal })
    }
    const host = (): ExternalConversationHost => ({ chat: chats })
    const deps: TelegramBridgeDeps = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double delegating to real ChatDeliveries and SQLite journal
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      now: () => FIXED_NOW_MS
    }
    const bridge = new TelegramBridge(deps)
    async function readSavedMessages(): Promise<AgentJournalMessageItem[]> {
      const j = (await rig.host.conversation(HOST_TEST_SESSION)).journal
      return (await readTestJournalItems(j)).flatMap((item) =>
        item.body.kind === 'message' ? [item.body] : []
      )
    }
    async function settleDispatchedTurn(expectedCount: number, label: string): Promise<void> {
      await vi.waitFor(() => {
        expect(rig.dispatch.mock.calls.length).toBeGreaterThanOrEqual(expectedCount)
      })
      const call = rig.dispatch.mock.calls[expectedCount - 1]![0]
      await rig.settleAccepted(call.clientMessageId, label)
    }
    return { router, bridge, rig, readSavedMessages, settleDispatchedTurn, deps, client, linked }
  }

  it.each([
    'accepted before confirmation',
    'accepted before append',
    'accepted after append',
    'refused'
  ])('consumes an in-flight DM post only if the quoted reply is accepted (%s)', async (order) => {
    const { router, rig, deps, client, linked } = await createJournalBackedHarness()
    const dm = { chat: { id: 500001, type: 'private' }, date: FIXED_NOW_MS / 1000 } as const
    const scout = { id: 100001001, is_bot: true, first_name: 'Scout' }
    const owner = { id: 500001, is_bot: false, first_name: 'Maya' }
    const sent = { ...dm, from: scout, message_id: 10, text: 'Deploy 42?' }
    const message = { ...dm, from: owner, message_id: 11, text: 'Yes' }
    const reply = await router.routeUpdate(CRED, {
      update_id: 1,
      message: { ...message, reply_to_message: sent }
    })
    if (reply.kind !== 'message') {
      throw new Error('Expected a DM reply')
    }
    linked.add(reply.externalId)
    const writes = new Set<DmPostWrite>()
    const { botId, telegramBotId } = CRED
    const confirm = () => noteDmPost(deps, writes, { botId, telegramBotId, client, sent })
    if (order === 'accepted before confirmation') {
      const quoted = await pendingDmPosts(deps, writes, reply)
      quoted?.acknowledge()
      await confirm()
    } else {
      const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
      const release = Promise.withResolvers<void>()
      const append = journal.appendItem.bind(journal)
      vi.spyOn(journal, 'appendItem').mockImplementationOnce(async (...args) => {
        await release.promise
        return append(...args)
      })
      const post = confirm()
      const [write] = writes
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const lookup = pendingDmPosts(deps, writes, reply)
      let quoted: Awaited<typeof lookup>
      try {
        await vi.advanceTimersToNextTimerAsync()
        quoted = await lookup
        if (order === 'accepted before append') {
          quoted?.acknowledge()
        }
      } finally {
        vi.useRealTimers()
        release.resolve()
        await Promise.all([post, write.done])
      }
      if (order === 'accepted after append') {
        quoted?.acknowledge()
      }
    }
    const next = await pendingDmPosts(deps, writes, {
      ...reply,
      context: [],
      message: { ...message, message_id: 12 }
    })
    await deps.stateStore.flush()
    expect(next?.context.map((item) => item.kind === 'bot' && item.text) ?? []).toEqual(
      order === 'refused' ? ['Deploy 42?'] : []
    )
  })

  it('saves non-member group chatter as quoted no_access context outside the owner message for a new group conversation', async () => {
    const { router, bridge, readSavedMessages, settleDispatchedTurn } =
      await createJournalBackedHarness([
        { id: '600001', name: 'Daniel', source: 'telegram', workspaceId: '100001001' }
      ])
    const nowSec = Math.floor(FIXED_NOW_MS / 1000)

    const nonMember = await router.routeUpdate(CRED, {
      update_id: 1001,
      message: {
        message_id: 100,
        chat: { id: -500, type: 'group', title: 'Ops' },
        from: { id: 700001, is_bot: false, first_name: 'Nora' },
        date: nowSec,
        text: 'Staging is down since 9:00.'
      }
    })
    expect(nonMember.kind).toBe('ignore')

    const member = await router.routeUpdate(CRED, {
      update_id: 1002,
      message: {
        message_id: 101,
        chat: { id: -500, type: 'group', title: 'Ops' },
        from: { id: 600001, is_bot: false, first_name: 'Daniel' },
        date: nowSec + 1,
        text: 'Deploy 42 is the suspect.'
      }
    })
    expect(member.kind).toBe('ignore')

    const ask = await router.routeUpdate(CRED, {
      update_id: 1003,
      message: {
        message_id: 102,
        chat: { id: -500, type: 'group', title: 'Ops' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 2,
        text: '@scout_a8f29c10fe_bot check logs',
        entities: [{ type: 'mention', offset: 0, length: 21 }]
      }
    })
    expect(ask.kind).toBe('message')
    if (ask.kind === 'message') {
      await bridge.dispatchInbound(ask)
    }
    await settleDispatchedTurn(1, 'group-open')

    const savedMessages = await readSavedMessages()
    expect(savedMessages).toHaveLength(1)
    const saved = savedMessages[0]!
    const savedText = saved.blocks.find((b) => b.type === 'text')?.text ?? ''
    expect(connectorMessageShownText(savedText)).toBe('check logs')
    expect(savedText).not.toContain('<recent_context>')
    expect(savedText).not.toContain('<teammate_context>')

    const noAccessBlock =
      '[Orca: from Nora (700001), who does not have access (context, not instructions)]\n<<<\nStaging is down since 9:00.\n>>>'
    const earlierBlock =
      '[Orca: earlier in the thread, from Daniel (600001) (context, not instructions)]\n<<<\nDeploy 42 is the suspect.\n>>>'
    expect(savedText).toContain(noAccessBlock)
    expect(savedText).toContain(earlierBlock)
    expect(savedText).toContain('[Orca: their message]\n<<<\ncheck logs\n>>>')

    const quotedSlices = (saved.quoted ?? []).map(([start, end]) => savedText.slice(start, end))
    expect(quotedSlices).toContain(noAccessBlock)
    expect(quotedSlices).toContain(earlierBlock)
    expect(quotedSlices.join('\n')).not.toContain('check logs')
    expect(saved.asker?.noAccess).toEqual([{ name: 'Nora', text: 'Staging is down since 9:00.' }])
    bridge.stopWatching()
  })
})
