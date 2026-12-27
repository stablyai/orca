import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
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
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function extractFirstCallbackData(replyMarkup: unknown): string {
  if (
    typeof replyMarkup !== 'object' ||
    replyMarkup === null ||
    !('inline_keyboard' in replyMarkup)
  ) {
    return ''
  }
  const kb = replyMarkup.inline_keyboard
  const btn: unknown = Array.isArray(kb) && Array.isArray(kb[0]) ? kb[0][0] : null
  return typeof btn === 'object' &&
    btn !== null &&
    'callback_data' in btn &&
    typeof btn.callback_data === 'string'
    ? btn.callback_data
    : ''
}

describe('TelegramBridge', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function makeDummyHost(): ExternalConversationHost {
    return {}
  }

  async function createHarness() {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: 100001001,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-bridge-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const bot = makeBot()
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => FIXED_NOW_MS
    })
    return { fake, stateStore, client, bot, router }
  }

  it('waits out a retry-after on every drain path and retries a failed outbox read', async () => {
    const { fake, stateStore, client, bot } = await createHarness()
    const row: JournalConnectorReplyRow = {
      account: telegramReplyAccount('100001001'),
      deliveryId: 'd-rate',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-1',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-rate',
        outcome: 'answered',
        prose: 'Rate limited answer',
        filledAt: FIXED_NOW_MS
      }
    }
    const sent = vi.fn(async () => undefined)
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [row],
      sent
    }
    const bridge = new TelegramBridge({
      seam: () => null,
      host: makeDummyHost,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => FIXED_NOW_MS
    })
    fake.injectNextError(FAKE_TOKEN, 'sendMessage', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry later',
      retryAfterSec: 30
    })
    await bridge.drainReplies('100001001')
    await bridge.drainReplies()
    expect(fake.recordedCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(1)
    expect(sent).not.toHaveBeenCalled()
    bridge.stopWatching()

    const onRetryAfter = vi.fn()
    await drainTelegramOutboxForBot({
      journal: {
        ...journal,
        readOwed: async () => {
          throw new Error('journal busy')
        }
      },
      telegramBotId: '100001001',
      client,
      stateStore,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      onRetryAfter,
      now: () => FIXED_NOW_MS
    })
    expect(onRetryAfter).toHaveBeenCalledWith(15_000)
  })

  it('masks raisedBy=orca prompts in groups, lets invited members approve, refuses strangers, and delivers scheduled replies', async () => {
    const { fake, stateStore, client, bot, router } = await createHarness()
    bot.members = [
      { id: '600001', name: 'Sam Rivera', source: 'telegram', workspaceId: '100001001' }
    ]
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const answerSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    const seamStub: Pick<ExternalConversationSeam, 'watch' | 'answer'> = {
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      answer: answerSpy
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double exercising watch+answer only
      seam: () => seamStub as ExternalConversationSeam,
      host: makeDummyHost,
      stateStore,
      getClient: (id) => (id === '100001001' ? client : null),
      listConnectedBotIds: () => ['100001001'],
      getBotForTelegramId: () => bot,
      now: () => FIXED_NOW_MS
    })
    bridge.startWatching()

    // Group prompt raised by Orca masks sensitive tool/summary details.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-orca',
        tool: 'bash',
        summary: 'SECRET_TOKEN_CMD',
        raisedBy: 'orca',
        options: [{ id: 'allow', label: 'PRIVATE_PROJECT_NAME' }]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && c.body.text === 'Needs attention in Orca.'
        )
      ).toBe(true)
    })
    expect(JSON.stringify(fake.recordedCalls)).not.toMatch(/SECRET_TOKEN_CMD|PRIVATE_PROJECT_NAME/)

    // A prompt longer than one Telegram message is cut to fit instead of being rejected.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:500009:dm' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-long',
        tool: 'bash',
        summary: 'L'.repeat(5000),
        raisedBy: 'conversation',
        options: [{ id: 'allow', label: 'Approve' }]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && String(c.body.text ?? '').length === 4096
        )
      ).toBe(true)
    })

    // Conversation DM prompt shows summary, refuses strangers, and allows owner or invited members to approve.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-1',
        tool: 'bash',
        summary: 'Run database migration?',
        raisedBy: 'conversation',
        options: [
          { id: 'allow', label: 'Approve' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'sendMessage' &&
            String(c.body.text ?? '').includes('Run database migration?')
        )
      ).toBe(true)
    })

    const sentPrompt = fake.recordedCalls.find(
      (c) =>
        c.method === 'sendMessage' && String(c.body.text ?? '').includes('Run database migration?')
    )
    const approveData = extractFirstCallbackData(sentPrompt?.body.reply_markup)
    expect(approveData).toMatch(/^p:[0-9a-f]+:0$/)
    expect(approveData.length).toBeLessThanOrEqual(64)

    const unauth = await router.routeUpdate(CRED, {
      update_id: 901,
      callback_query: {
        id: 'cb-unauth',
        from: { id: 999999, is_bot: false, first_name: 'Intruder' },
        data: approveData
      }
    })
    if (unauth.kind === 'callback') {
      await bridge.handleCallback(unauth)
    }
    expect(answerSpy).not.toHaveBeenCalled()
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'answerCallbackQuery' &&
          c.body.callback_query_id === 'cb-unauth' &&
          c.body.text ===
            'Only the bot’s owner and people they added can answer. Ask the owner to add you.' &&
          c.body.show_alert === true
      )
    ).toBe(true)

    // A failed callback acknowledgement, then a refused answer: no check mark, prompt still open.
    const tapAsOwner = async (updateId: number) => {
      const tap = await router.routeUpdate(CRED, {
        update_id: updateId,
        callback_query: {
          id: `cb-owner-${updateId}`,
          from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
          data: approveData
        }
      })
      if (tap.kind === 'callback') {
        await bridge.handleCallback(tap)
      }
    }
    fake.injectNextError(FAKE_TOKEN, 'answerCallbackQuery', {
      status: 500,
      errorCode: 500,
      description: 'Internal Server Error'
    })
    await tapAsOwner(902)
    expect(answerSpy).not.toHaveBeenCalled()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one refused Delivery from the accepted-only spy
    answerSpy.mockResolvedValueOnce({ outcome: 'refused', reason: 'chat_gone' } as never)
    await tapAsOwner(903)
    expect(fake.recordedCalls.some((c) => c.method === 'editMessageText')).toBe(false)
    await tapAsOwner(904)
    expect(fake.recordedCalls.some((c) => c.method === 'editMessageText')).toBe(true)
    expect(answerSpy).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
      'prompt-1',
      'allow',
      expect.objectContaining({
        deliveryId: 'tg-answer:cb-owner-904',
        asker: expect.objectContaining({ userId: '500001', role: 'owner' }),
        reply: expect.objectContaining({ account: 'telegram:100001001' })
      })
    )

    // Invited member can approve an approval prompt in a group thread; stranger is refused.
    watchListener!({
      kind: 'prompt',
      conversation: { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      prompt: {
        kind: 'approval',
        promptId: 'prompt-member',
        tool: 'bash',
        summary: 'Deploy staging?',
        raisedBy: 'conversation',
        options: [
          { id: 'allow', label: 'Approve' },
          { id: 'deny', label: 'Deny' }
        ]
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Deploy staging?')
        )
      ).toBe(true)
    })
    const memberPrompt = fake.recordedCalls.find(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Deploy staging?')
    )
    const memberApproveData = extractFirstCallbackData(memberPrompt?.body.reply_markup)
    const memberTap = await router.routeUpdate(CRED, {
      update_id: 905,
      callback_query: {
        id: 'cb-member',
        from: { id: 600001, is_bot: false, first_name: 'Sam', last_name: 'Rivera' },
        data: memberApproveData
      }
    })
    if (memberTap.kind === 'callback') {
      await bridge.handleCallback(memberTap)
    }
    expect(answerSpy).toHaveBeenCalledWith(
      expect.anything(),
      { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
      'prompt-member',
      'allow',
      expect.objectContaining({
        deliveryId: 'tg-answer:cb-member',
        asker: expect.objectContaining({ userId: '600001', role: 'member' }),
        reply: expect.objectContaining({ account: 'telegram:100001001' })
      })
    )
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'editMessageText' &&
          String(c.body.text ?? '').includes('✓ Approve by Sam Rivera')
      )
    ).toBe(true)
    bridge.stopWatching()
  })
})
