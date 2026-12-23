import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import {
  telegramConversationExternalId,
  type TelegramConversationTarget
} from './telegram-addressing'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const DM: TelegramConversationTarget = { kind: 'dm', telegramBotId: BOT_ID, chatId: 500001 }
const GROUP: TelegramConversationTarget = {
  kind: 'chain',
  telegramBotId: BOT_ID,
  chatId: -100500,
  rootMessageId: 21
}
const TOPIC: TelegramConversationTarget = {
  kind: 'topic',
  telegramBotId: BOT_ID,
  chatId: -100600,
  threadId: 7
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function createHarness() {
  const fake = new FakeTelegramServer()
  const baseUrl = await fake.start()
  cleanups.push(() => fake.close())
  fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Scout' })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-plan-status-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
  const bot = BotSchema.parse({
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
    createdAt: 1,
    updatedAt: 1
  })
  let emit: (e: ConversationEvent | ConversationSnapshot) => void = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for admission and activity
  const seam = {
    receipts: { known: () => false },
    linkedChat: () => null,
    start: async (_host: unknown, key: { source: 'telegram'; externalId: string }) => ({
      conversation: key,
      initial: { outcome: 'accepted' as const }
    }),
    watch: (_host: unknown, listener: typeof emit) => {
      emit = listener
      return () => {}
    }
  } as unknown as ExternalConversationSeam
  let now = 1_000
  const bridge = new TelegramBridge({
    seam: () => seam,
    host: () => ({}),
    stateStore: new TelegramStateStore(join(dir, 'state.json')),
    getClient: () => client,
    listConnectedBotIds: () => [BOT_ID],
    getBotForTelegramId: () => bot,
    now: () => now
  })
  cleanups.push(() => bridge.stopWatching())
  const edit = vi.spyOn(client, 'editMessageText')
  return {
    fake,
    ask: (target: TelegramConversationTarget, messageId: number) =>
      bridge.dispatchInbound({
        kind: 'message',
        bot,
        botRef: { telegramBotId: BOT_ID, botUsername: 'scout_bot', botId: bot.id },
        message: {
          message_id: messageId,
          chat: { id: target.chatId, type: target.kind === 'dm' ? 'private' : 'supergroup' },
          date: 1,
          text: 'Fix the login test'
        },
        externalId: telegramConversationExternalId(target),
        target,
        text: 'Fix the login test',
        senderId: '500001',
        senderName: 'Maya Lin',
        role: 'owner',
        isDm: target.kind === 'dm',
        isNewThread: true,
        context: []
      }),
    /** Tells one activity `gapMs` after the last and returns the edits it made. */
    tell: async (
      target: TelegramConversationTarget,
      text: string,
      steps?: ConnectorTurnActivityStep[],
      gapMs = 3_000
    ) => {
      now += gapMs
      const before = fake.recordedCalls.length
      const calls = edit.mock.calls.length
      emit({
        kind: 'activity',
        conversation: { source: 'telegram', externalId: telegramConversationExternalId(target) },
        worktreeId: 'ws-scout',
        paneKey: 'pane-1',
        turnId: 1,
        text,
        ...(steps ? { steps } : {})
      })
      await new Promise((resolve) => setImmediate(resolve))
      await Promise.allSettled(edit.mock.results.slice(calls).map((r) => r.value))
      return fake.recordedCalls
        .slice(before)
        .filter((c) => c.method === 'editMessageText')
        .map((c) => c.body)
    }
  }
}

const PLAN: ConnectorTurnActivityStep[] = [
  { title: 'Find why the test fails', status: 'completed' },
  { title: 'Fix the login check', status: 'in_progress' },
  { title: 'Run all tests again', status: 'pending' }
]

it('shows each running conversation its own plan in a DM, a group and a topic', async () => {
  const h = await createHarness()
  await Promise.all([h.ask(DM, 11), h.ask(GROUP, 21), h.ask(TOPIC, 31)])

  for (const target of [DM, GROUP, TOPIC]) {
    const steps = PLAN.map((step) => ({ ...step, title: `${step.title} (${target.kind})` }))
    const edits = await h.tell(target, 'Running the login tests', steps)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({
      chat_id: target.chatId,
      text: [
        'Running the login tests',
        '',
        `✓ Find why the test fails (${target.kind})`,
        `▸ Fix the login check (${target.kind})`,
        `○ Run all tests again (${target.kind})`
      ].join('\n'),
      reply_markup: { inline_keyboard: [[{ text: 'Stop' }]] }
    })
  }
  const [plain] = await h.tell(DM, 'Reading login.ts')
  expect(plain?.text).toBe('Reading login.ts')
  expect(plain).not.toHaveProperty('link_preview_options')
})

it('keeps markup literal and a plan of very long steps inside the message limit', async () => {
  const h = await createHarness()
  await h.ask(DM, 11)

  const [marked] = await h.tell(DM, 'Running tests', [
    { title: 'Fix <b>login</b> & *_`[x](y)', status: 'in_progress' }
  ])
  expect(marked?.text).toBe('Running tests\n\n▸ Fix <b>login</b> & *_`[x](y)')
  expect(marked).not.toHaveProperty('parse_mode')

  const long = Array.from({ length: 20 }, () => ({
    title: '&'.repeat(5_000),
    status: 'pending' as const
  }))
  const [clipped] = await h.tell(DM, 'Running tests', long)
  const lines = String(clipped?.text).split('\n')
  expect(lines).toHaveLength(11)
  expect(lines[2]).toBe(`○ ${'&'.repeat(119)}…`)
  expect(lines.at(-1)).toBe('○ 12 more')
  expect(String(clipped?.text).length).toBeLessThan(4_096)
})

it('makes no edit when nothing changed, and sends the plan again after Telegram refused it', async () => {
  const h = await createHarness()
  await h.ask(DM, 11)
  expect(await h.tell(DM, 'Running tests', PLAN)).toHaveLength(1)
  expect(await h.tell(DM, 'Running tests', PLAN)).toHaveLength(0)
  // The 3-second source timer can land a millisecond early; that plan must not be lost.
  expect(await h.tell(DM, 'Running tests', PLAN.slice(0, 2), 2_999)).toHaveLength(1)

  h.fake.injectNextError(TOKEN, 'editMessageText', {
    status: 429,
    errorCode: 429,
    description: 'Too Many Requests: retry after 3',
    retryAfterSec: 3
  })
  const done = PLAN.map((step) => ({ ...step, status: 'completed' as const }))
  expect(await h.tell(DM, 'Running tests', done)).toHaveLength(1)
  expect(await h.tell(DM, 'Running tests', done)).toHaveLength(1)
  expect(await h.tell(DM, 'Running tests', done)).toHaveLength(0)
})
