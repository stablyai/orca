import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const FAKE_TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000

const CRED: TelegramBotCredential = {
  telegramBotId: BOT_ID,
  botToken: FAKE_TOKEN,
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

function makeBot(): Bot {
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
    members: [],
    slack: null,
    linear: null,
    github: null,
    telegramMirror: true,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

describe('Telegram reply drain reaction clearing', () => {
  const dirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('journals replies and delivers other chats without waiting for a stalled reaction removal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const dir = mkdtempSync(join(tmpdir(), 'telegram-reaction-nonblocking-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const bot = makeBot()
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => FIXED_NOW_MS
    })

    const order: string[] = []
    const clearGates = new Map<number, ReturnType<typeof Promise.withResolvers<void>>>([
      [60, Promise.withResolvers<void>()],
      [62, Promise.withResolvers<void>()]
    ])
    let msgSeq = 500
    const jsonResp = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' }
      })

    const client = new TelegramBotApiClient({
      token: FAKE_TOKEN,
      fetchFn: async (input, init) => {
        const method = String(input).split('/').pop()!
        const parsed: unknown = init?.body ? JSON.parse(String(init.body)) : null
        const field = (key: string): unknown =>
          typeof parsed === 'object' && parsed !== null && key in parsed
            ? Reflect.get(parsed, key)
            : undefined
        if (method === 'setMessageReaction') {
          const reaction = field('reaction')
          const isClear = Array.isArray(reaction) && reaction.length === 0
          const messageId = Number(field('message_id'))
          if (isClear) {
            order.push(`clear:${messageId}:start`)
            const gate = clearGates.get(messageId)
            if (gate) {
              await gate.promise
            }
            order.push(`clear:${messageId}:end`)
          }
          return jsonResp({ ok: true, result: true })
        }
        if (method === 'sendMessage') {
          const chatId = Number(field('chat_id'))
          const text = String(field('text') ?? '')
          if (text !== 'Working on it…') {
            order.push(`send:${chatId}`)
            if (chatId === 500003) {
              return jsonResp(
                {
                  ok: false,
                  error_code: 403,
                  description: 'Forbidden: bot was blocked by the user'
                },
                403
              )
            }
          }
          msgSeq += 1
          return jsonResp({
            ok: true,
            result: {
              message_id: msgSeq,
              chat: { id: chatId, type: 'private' },
              date: Math.floor(FIXED_NOW_MS / 1000),
              text
            }
          })
        }
        return jsonResp({ ok: true, result: true })
      }
    })

    const owedRows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...owedRows],
      fillOutcomes: async () => false,
      readOwed: async (account, after, limit) =>
        owedRows
          .filter((r) => r.account === account && (after === null || r.deliveryId > after))
          .slice(0, limit),
      sent: async (rows) => {
        for (const r of rows) {
          order.push(`sent:${r.deliveryId}`)
          const idx = owedRows.findIndex((o) => o.deliveryId === r.deliveryId)
          if (idx !== -1) {
            owedRows.splice(idx, 1)
          }
        }
      }
    }
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'send' | 'start' | 'linkedChat'> & {
      receipts: { known: () => boolean }
    } = {
      receipts: { known: () => false },
      watch: () => () => {},
      linkedChat: () => null,
      send: async () => ({ outcome: 'accepted' as const }),
      start: async (_h, key) => ({ conversation: key, initial: { outcome: 'accepted' as const } })
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => FIXED_NOW_MS
    })

    const inbound = async (updateId: number, chatId: number, messageId: number, text: string) => {
      const routed = await router.routeUpdate(CRED, {
        update_id: updateId,
        message: {
          message_id: messageId,
          chat: { id: chatId, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
          date: Math.floor(FIXED_NOW_MS / 1000),
          text
        }
      })
      if (routed.kind === 'message') {
        await bridge.dispatchInbound(routed)
      }
    }

    const row = (chatId: number, messageId: number, prose: string): JournalConnectorReplyRow => ({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: `tg:${BOT_ID}:${chatId}:${messageId}`,
      conversation: { source: 'telegram', externalId: `telegram:${BOT_ID}:${chatId}:dm` },
      sessionId: `s-${chatId}`,
      epoch: 'e-1',
      messageId: `m-${messageId}`,
      queued: false,
      fill: {
        answerDeliveryId: `ans-${messageId}`,
        outcome: 'answered',
        prose,
        filledAt: FIXED_NOW_MS
      }
    })

    // 1. Normal delivery: chat A's stalled reaction clear must not block journal.sent or chat B.
    await inbound(201, 500001, 60, 'question A')
    owedRows.push(row(500001, 60, 'Answer A'), row(500002, 61, 'Answer B'))

    await bridge.drainReplies(BOT_ID)
    await vi.waitFor(() => expect(order).toContain('clear:60:start'))
    expect(order.indexOf(`sent:tg:${BOT_ID}:500001:60`)).toBeGreaterThan(-1)
    expect(order.indexOf(`sent:tg:${BOT_ID}:500001:60`)).toBeLessThan(
      order.indexOf('clear:60:start')
    )
    expect(order).toContain('send:500002')
    expect(order).toContain(`sent:tg:${BOT_ID}:500002:61`)
    expect(order).not.toContain('clear:60:end')
    expect(timeoutSpy).toHaveBeenCalledWith(5_000)

    // 2. Permanent send failure (403): journal.sent precedes clear and next chat is not blocked.
    await inbound(202, 500003, 62, 'question C')
    owedRows.push(row(500003, 62, 'Answer C'), row(500004, 63, 'Answer D'))

    await bridge.drainReplies(BOT_ID)
    await vi.waitFor(() => expect(order).toContain('clear:62:start'))
    expect(order.indexOf(`sent:tg:${BOT_ID}:500003:62`)).toBeGreaterThan(-1)
    expect(order.indexOf(`sent:tg:${BOT_ID}:500003:62`)).toBeLessThan(
      order.indexOf('clear:62:start')
    )
    expect(order).toContain('send:500004')
    expect(order).toContain(`sent:tg:${BOT_ID}:500004:63`)
    expect(order).not.toContain('clear:62:end')

    clearGates.get(60)!.resolve()
    clearGates.get(62)!.resolve()
    await vi.waitFor(() => {
      expect(order).toContain('clear:60:end')
      expect(order).toContain('clear:62:end')
    })
    warn.mockRestore()
    bridge.stopWatching()
  })
})
