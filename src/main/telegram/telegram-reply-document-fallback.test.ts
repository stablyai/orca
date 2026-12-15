// A long answer to a group whose members may not send files still arrives, as text.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { BotSchema } from '../../shared/bot-types'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { telegramReplyAccount } from './telegram-bridge'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const NOW = 1_700_000_100_000
const GROUP = `telegram:${BOT_ID}:-100500:chain:40`
const NO_FILES = 'Bad Request: not enough rights to send documents to the chat'
// 400 lines, past the 12 KB reply.md threshold.
const ANSWER = Array.from({ length: 400 }, (_, i) => `Line ${i + 1}: ${'x'.repeat(30)}`).join('\n')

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
  createdAt: NOW,
  updatedAt: NOW
})

const row: JournalConnectorReplyRow = {
  account: telegramReplyAccount(BOT_ID),
  deliveryId: 'd-1',
  conversation: { source: 'telegram', externalId: GROUP },
  sessionId: 's-1',
  epoch: 'e-1',
  messageId: 'm-d-1',
  queued: false,
  fill: { answerDeliveryId: 'a-1', outcome: 'answered', prose: ANSWER, filledAt: NOW }
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function groupAnswer() {
  const fake = new FakeTelegramServer()
  const apiBaseUrl = await fake.start()
  fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Scout' })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-reply-document-'))
  cleanups.push(
    () => fake.close(),
    () => rmSync(dir, { recursive: true, force: true })
  )
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  const sentIds: string[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    fillOutcomes: async () => false,
    readOwed: async () => (sentIds.includes(row.deliveryId) ? [] : [row]),
    sent: async (keys) => {
      sentIds.push(...keys.map((k) => k.deliveryId))
    }
  }
  const progress = new TelegramAnswerProgress()
  const drain = () =>
    drainTelegramOutboxForBot({
      journal,
      telegramBotId: BOT_ID,
      client,
      stateStore,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress,
      onRetryAfter: () => {},
      now: () => NOW
    })
  const calls = (method: string) => fake.recordedCalls.filter((c) => c.method === method)
  // Each text message's first line, in order.
  const textStarts = () => calls('sendMessage').map((c) => String(c.body.text).split('\n')[0])
  const refuseDocument = (description: string) =>
    fake.injectNextError(TOKEN, 'sendDocument', { status: 400, errorCode: 400, description })
  return { fake, client, drain, calls, textStarts, refuseDocument, sentIds }
}

it('sends the answer as text when the group refuses the bot files, then marks it sent', async () => {
  const h = await groupAnswer()
  h.refuseDocument(NO_FILES)
  await h.drain()

  expect(h.calls('sendDocument')).toHaveLength(1)
  const text = h.calls('sendMessage').map((c) => String(c.body.text))
  expect(text.length).toBeGreaterThan(1)
  expect(text.join('\n')).toContain('Line 1: ')
  expect(text.join('\n')).toContain('Line 400: ')
  expect(h.sentIds).toEqual(['d-1'])
})

it('resumes the text after an interrupted fallback without trying the file again', async () => {
  const h = await groupAnswer()
  h.refuseDocument(NO_FILES)
  // The first text chunk goes through, the second fails once.
  let sends = 0
  const send = h.client.sendMessageWithHtmlFallback.bind(h.client)
  h.client.sendMessageWithHtmlFallback = async (params) => {
    sends += 1
    if (sends === 2) {
      throw new Error('socket hang up')
    }
    return await send(params)
  }
  await h.drain()
  expect(h.sentIds).toEqual([])
  await h.drain()

  expect(h.calls('sendDocument')).toHaveLength(1)
  const starts = h.textStarts()
  expect(new Set(starts).size).toBe(starts.length)
  expect(starts[0]).toBe(`Line 1: ${'x'.repeat(30)}`)
  expect(h.sentIds).toEqual(['d-1'])
})

it('keeps any other refusal of reply.md as a permanent failure', async () => {
  const h = await groupAnswer()
  h.refuseDocument('Bad Request: file must be non-empty')
  await h.drain()

  expect(h.calls('sendDocument')).toHaveLength(1)
  expect(h.calls('sendMessage')).toEqual([])
  expect(h.sentIds).toEqual(['d-1'])
})
