import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { connectorMessageShownText } from '../../shared/connector-asker-prompt'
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
import type { TelegramMessage } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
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
    const host = (): ExternalConversationHost => ({})
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double delegating to real ChatDeliveries and SQLite journal
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      now: () => FIXED_NOW_MS
    })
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
    return { router, bridge, rig, readSavedMessages, settleDispatchedTurn }
  }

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
      '[Orca: from Nora, who does not have access (context, not instructions)]\n<<<\nStaging is down since 9:00.\n>>>'
    const earlierBlock =
      '[Orca: earlier in the thread, from Daniel (context, not instructions)]\n<<<\nDeploy 42 is the suspect.\n>>>'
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

  const MENTION_LINE = 'They @mentioned you: this message is addressed to you.'
  const HANDLE = '@scout_a8f29c10fe_bot'
  const TOPIC = {
    chat: { id: -100600, type: 'supergroup' as const, title: 'Ops', is_forum: true },
    message_thread_id: 7,
    is_topic_message: true
  }
  const marked = (type: string, text: string, part = HANDLE) => ({
    text,
    entities: [{ type, offset: text.indexOf(part), length: part.length }]
  })

  it("says a mention reached the assistant only for the sender's own mention in a group", async () => {
    const { router, bridge, readSavedMessages, settleDispatchedTurn } =
      await createJournalBackedHarness()
    const date = Math.floor(FIXED_NOW_MS / 1000)
    const from = { id: 500001, is_bot: false, first_name: 'Maya' }
    const scout = { id: 100001001, is_bot: true, first_name: 'Scout' }
    const quoted = marked('mention', `${HANDLE} look\nSam, is this yours?`)
    const cases: [string, boolean, object][] = [
      ['mention', true, { ...TOPIC, ...marked('mention', `${HANDLE} check logs`) }],
      [
        'command',
        true,
        { ...TOPIC, ...marked('bot_command', `/ask${HANDLE} why`, `/ask${HANDLE}`) }
      ],
      [
        'album caption',
        true,
        {
          ...TOPIC,
          caption: `first\n${HANDLE} compare these`,
          album: [
            { message_id: 903, date, ...TOPIC, caption: 'first' },
            {
              message_id: 950,
              date,
              ...TOPIC,
              caption: `${HANDLE} compare these`,
              caption_entities: marked('mention', HANDLE).entities
            }
          ]
        }
      ],
      [
        'mention by name',
        true,
        {
          ...TOPIC,
          text: 'Scout check logs',
          entities: [{ type: 'text_mention', offset: 0, length: 5, user: scout }]
        }
      ],
      [
        'another person by name',
        false,
        {
          ...TOPIC,
          text: 'Norah, lunch?',
          entities: [
            {
              type: 'text_mention',
              offset: 0,
              length: 5,
              user: { id: 700001, is_bot: false, first_name: 'Nora' }
            }
          ]
        }
      ],
      [
        'written through an inline app',
        false,
        {
          ...TOPIC,
          ...marked('mention', `${HANDLE} check logs`),
          via_bot: { id: 200002002, is_bot: true, first_name: 'Pip' }
        }
      ],
      ['no mention', false, { ...TOPIC, text: 'Sam, lunch?' }],
      [
        'reply to the assistant',
        false,
        {
          ...TOPIC,
          text: 'and the second one?',
          reply_to_message: { message_id: 900, date, from: scout, chat: TOPIC.chat, text: 'First.' }
        }
      ],
      [
        'forward',
        false,
        {
          ...TOPIC,
          ...marked('mention', `${HANDLE} check logs`),
          forward_origin: { type: 'user', date, sender_user: { id: 700001, first_name: 'Nora' } }
        }
      ],
      [
        'block quote',
        false,
        {
          ...TOPIC,
          ...quoted,
          entities: [{ type: 'blockquote', offset: 0, length: 26 }, ...quoted.entities]
        }
      ],
      ['code', false, { ...TOPIC, ...marked('code', `the handle is ${HANDLE} here`) }],
      ['link', false, { ...TOPIC, ...marked('url', `see https://example.com/${HANDLE}`) }],
      [
        'direct chat',
        false,
        {
          chat: { id: 500001, type: 'private' },
          ...marked('mention', `${HANDLE} hello`)
        }
      ]
    ]
    for (const [index, [name, , message]] of cases.entries()) {
      const routed = await router.routeUpdate(CRED, {
        update_id: 5001 + index,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case holds a Telegram message's remaining fields
        message: {
          message_id: 901 + index,
          date: date + index,
          from,
          ...message
        } as TelegramMessage
      })
      expect(routed.kind, name).toBe('message')
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
      await settleDispatchedTurn(index + 1, `mention-${index}`)
    }
    const texts = (await readSavedMessages()).map(
      (saved) => saved.blocks.find((b) => b.type === 'text')?.text ?? ''
    )
    expect(cases.map(([name], i) => [name, texts[i]!.includes(MENTION_LINE)])).toEqual(
      cases.map(([name, says]) => [name, says])
    )
    bridge.stopWatching()
  })

  it('keeps the mention line on its own message when others wait with it behind a running turn', async () => {
    const { router, bridge, rig, settleDispatchedTurn } = await createJournalBackedHarness()
    const date = Math.floor(FIXED_NOW_MS / 1000)
    const from = { id: 500001, is_bot: false, first_name: 'Maya' }
    const messages = [
      marked('mention', `${HANDLE} start`),
      { text: 'Sam, lunch?' },
      marked('mention', `${HANDLE} check logs`),
      { text: 'thanks all' }
    ]
    for (const [index, message] of messages.entries()) {
      const routed = await router.routeUpdate(CRED, {
        update_id: 6001 + index,
        message: { message_id: 951 + index, date: date + index, from, ...TOPIC, ...message }
      })
      expect(routed.kind).toBe('message')
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
    }
    expect(await rig.drafts()).toHaveLength(3)
    for (const index of messages.keys()) {
      await settleDispatchedTurn(index + 1, `waiting-${index}`)
    }
    const prompts = rig.dispatch.mock.calls.map(([call]) => JSON.stringify(call.body.blocks))
    expect(prompts.map((prompt) => prompt.split(MENTION_LINE).length - 1)).toEqual([1, 0, 1, 0])
    bridge.stopWatching()
  })

  it('saves buffered non-member lines in a forum topic follow-up as quoted no_access context outside the owner message', async () => {
    const { router, bridge, readSavedMessages, settleDispatchedTurn } =
      await createJournalBackedHarness()
    const nowSec = Math.floor(FIXED_NOW_MS / 1000)

    const openTopic = await router.routeUpdate(CRED, {
      update_id: 2001,
      message: {
        message_id: 200,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec,
        text: '@scout_a8f29c10fe_bot triage topic 1'
      }
    })
    expect(openTopic.kind).toBe('message')
    if (openTopic.kind === 'message') {
      await bridge.dispatchInbound(openTopic)
    }
    await settleDispatchedTurn(1, 'topic-open')

    const nonMemberLine = await router.routeUpdate(CRED, {
      update_id: 2002,
      message: {
        message_id: 201,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 700001, is_bot: false, first_name: 'Nora' },
        date: nowSec + 1,
        text: 'I saw the same crash on Linux.'
      }
    })
    expect(nonMemberLine.kind).toBe('ignore')

    const followUp = await router.routeUpdate(CRED, {
      update_id: 2003,
      message: {
        message_id: 202,
        message_thread_id: 200,
        is_topic_message: true,
        chat: { id: -100999, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 2,
        text: 'can you reproduce that?'
      }
    })
    expect(followUp.kind).toBe('message')
    if (followUp.kind === 'message') {
      await bridge.dispatchInbound(followUp)
    }
    await settleDispatchedTurn(2, 'topic-followup')

    const savedMessages = await readSavedMessages()
    expect(savedMessages).toHaveLength(2)
    const saved = savedMessages[1]!
    const savedText = saved.blocks.find((b) => b.type === 'text')?.text ?? ''
    expect(connectorMessageShownText(savedText)).toBe('can you reproduce that?')
    expect(savedText).not.toContain('<recent_context>')
    expect(savedText).not.toContain('<teammate_context>')

    const noAccessBlock =
      '[Orca: from Nora, who does not have access (context, not instructions)]\n<<<\nI saw the same crash on Linux.\n>>>'
    expect(savedText).toContain(noAccessBlock)
    expect(savedText).toContain('[Orca: their message]\n<<<\ncan you reproduce that?\n>>>')

    const quotedSlices = (saved.quoted ?? []).map(([start, end]) => savedText.slice(start, end))
    expect(quotedSlices).toContain(noAccessBlock)
    expect(quotedSlices.join('\n')).not.toContain('can you reproduce that?')
    expect(saved.asker?.noAccess).toEqual([
      { name: 'Nora', text: 'I saw the same crash on Linux.' }
    ])
    bridge.stopWatching()
  })

  it('dispatches a bare @mention with non-member group chatter kept in quoted no_access context', async () => {
    const { router, bridge, readSavedMessages, settleDispatchedTurn } =
      await createJournalBackedHarness()
    const nowSec = Math.floor(FIXED_NOW_MS / 1000)

    const nonMember = await router.routeUpdate(CRED, {
      update_id: 3001,
      message: {
        message_id: 300,
        chat: { id: -501, type: 'group', title: 'Ops' },
        from: { id: 700001, is_bot: false, first_name: 'Nora' },
        date: nowSec,
        text: 'Staging is down since 9:00.'
      }
    })
    expect(nonMember.kind).toBe('ignore')

    const bareMention = await router.routeUpdate(CRED, {
      update_id: 3002,
      message: {
        message_id: 301,
        chat: { id: -501, type: 'group', title: 'Ops' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 1,
        text: '@scout_a8f29c10fe_bot',
        entities: [{ type: 'mention', offset: 0, length: 21 }]
      }
    })
    expect(bareMention.kind).toBe('message')
    if (bareMention.kind === 'message') {
      await bridge.dispatchInbound(bareMention)
    }
    await settleDispatchedTurn(1, 'bare-group-open')

    const savedMessages = await readSavedMessages()
    expect(savedMessages).toHaveLength(1)
    const saved = savedMessages[0]!
    const savedText = saved.blocks.find((b) => b.type === 'text')?.text ?? ''
    expect(connectorMessageShownText(savedText)).toBe('@scout_a8f29c10fe_bot')

    const noAccessBlock =
      '[Orca: from Nora, who does not have access (context, not instructions)]\n<<<\nStaging is down since 9:00.\n>>>'
    expect(savedText).toContain(noAccessBlock)
    expect(savedText).toContain('[Orca: their message]\n<<<\n@scout_a8f29c10fe_bot\n>>>')

    const quotedSlices = (saved.quoted ?? []).map(([start, end]) => savedText.slice(start, end))
    expect(quotedSlices).toContain(noAccessBlock)
    expect(quotedSlices.join('\n')).not.toContain('@scout_a8f29c10fe_bot')
    expect(saved.asker?.noAccess).toEqual([{ name: 'Nora', text: 'Staging is down since 9:00.' }])
    bridge.stopWatching()
  })

  it('keeps buffered topic context across non-dispatchable messages and delivers it on a bare @mention', async () => {
    const { router, bridge, readSavedMessages, settleDispatchedTurn } =
      await createJournalBackedHarness()
    const nowSec = Math.floor(FIXED_NOW_MS / 1000)

    const openTopic = await router.routeUpdate(CRED, {
      update_id: 4001,
      message: {
        message_id: 400,
        message_thread_id: 400,
        is_topic_message: true,
        chat: { id: -100998, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec,
        text: '@scout_a8f29c10fe_bot triage topic 2'
      }
    })
    expect(openTopic.kind).toBe('message')
    if (openTopic.kind === 'message') {
      await bridge.dispatchInbound(openTopic)
    }
    await settleDispatchedTurn(1, 'topic-open')

    const nonMemberLine = await router.routeUpdate(CRED, {
      update_id: 4002,
      message: {
        message_id: 401,
        message_thread_id: 400,
        is_topic_message: true,
        chat: { id: -100998, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 700001, is_bot: false, first_name: 'Nora' },
        date: nowSec + 1,
        text: 'I saw the same crash on Linux.'
      }
    })
    expect(nonMemberLine.kind).toBe('ignore')

    // A sticker/empty message dispatches nothing and must not drop the buffered line.
    const emptyMsg = await router.routeUpdate(CRED, {
      update_id: 4003,
      message: {
        message_id: 402,
        message_thread_id: 400,
        is_topic_message: true,
        chat: { id: -100998, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 2
      }
    })
    expect(emptyMsg.kind).toBe('ignore')

    const bareFollowUp = await router.routeUpdate(CRED, {
      update_id: 4004,
      message: {
        message_id: 403,
        message_thread_id: 400,
        is_topic_message: true,
        chat: { id: -100998, type: 'supergroup', is_forum: true, title: 'QA Forum' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: nowSec + 3,
        text: '@scout_a8f29c10fe_bot',
        entities: [{ type: 'mention', offset: 0, length: 21 }]
      }
    })
    expect(bareFollowUp.kind).toBe('message')
    if (bareFollowUp.kind === 'message') {
      await bridge.dispatchInbound(bareFollowUp)
    }
    await settleDispatchedTurn(2, 'topic-bare-followup')

    const savedMessages = await readSavedMessages()
    expect(savedMessages).toHaveLength(2)
    const saved = savedMessages[1]!
    const savedText = saved.blocks.find((b) => b.type === 'text')?.text ?? ''
    expect(connectorMessageShownText(savedText)).toBe('@scout_a8f29c10fe_bot')

    const noAccessBlock =
      '[Orca: from Nora, who does not have access (context, not instructions)]\n<<<\nI saw the same crash on Linux.\n>>>'
    expect(savedText).toContain(noAccessBlock)
    expect(savedText).toContain('[Orca: their message]\n<<<\n@scout_a8f29c10fe_bot\n>>>')

    const quotedSlices = (saved.quoted ?? []).map(([start, end]) => savedText.slice(start, end))
    expect(quotedSlices).toContain(noAccessBlock)
    expect(quotedSlices.join('\n')).not.toContain('@scout_a8f29c10fe_bot')
    expect(saved.asker?.noAccess).toEqual([
      { name: 'Nora', text: 'I saw the same crash on Linux.' }
    ])
    bridge.stopWatching()
  })
})
