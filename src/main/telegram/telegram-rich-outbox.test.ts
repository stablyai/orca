import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = `${BOT_ID}:TEST_ONLY_rich_${'r'.repeat(20)}`
const NOW = 1_700_000_100_000
const DM = `telegram:${BOT_ID}:500001:dm`
const GROUP = `telegram:${BOT_ID}:-100500:chain:40`
const TABLE = '| A | B |\n| --- | --- |\n| one | two |'

function row(
  deliveryId: string,
  answerDeliveryId: string,
  prose: string,
  externalId = DM
): JournalConnectorReplyRow {
  return {
    account: telegramReplyAccount(BOT_ID),
    deliveryId,
    conversation: { source: 'telegram', externalId },
    sessionId: 's-1',
    epoch: 'e-1',
    messageId: `m-${deliveryId}`,
    queued: false,
    fill: { answerDeliveryId, outcome: 'answered', prose, filledAt: NOW }
  }
}

function memoryJournal(rows: JournalConnectorReplyRow[]) {
  const sentIds: string[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    fillOutcomes: async () => false,
    readOwed: async (_account, after, limit) =>
      rows
        .filter((r) => !sentIds.includes(r.deliveryId))
        .sort((a, b) => a.deliveryId.localeCompare(b.deliveryId))
        .filter((r) => after === null || r.deliveryId > after)
        .slice(0, limit),
    sent: async (keys) => {
      sentIds.push(...keys.map((k) => k.deliveryId))
    }
  }
  return { journal, sentIds }
}

describe('Telegram Rich Message outbox recovery', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!()
    }
  })

  async function harness() {
    const fake = new FakeTelegramServer()
    const baseUrl = await fake.start()
    fake.registerBot(TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-rich-outbox-'))
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    cleanups.push(async () => {
      await stateStore.flush().catch(() => undefined)
      await fake.close()
      rmSync(dir, { recursive: true, force: true })
    })
    return {
      fake,
      client,
      stateStore,
      calls: (method: string) => fake.recordedCalls.filter((c) => c.method === method)
    }
  }

  const drain = (
    h: Awaited<ReturnType<typeof harness>>,
    journal: ConnectorReplyJournal,
    extra: {
      progress?: TelegramAnswerProgress
      stateStore?: TelegramStateStore
      onRetryAfter?: (delayMs: number) => void
    } = {}
  ) =>
    drainTelegramOutboxForBot({
      journal,
      telegramBotId: BOT_ID,
      client: h.client,
      stateStore: extra.stateStore ?? h.stateStore,
      getBot: () => null,
      finishSlot: async () => undefined,
      progress: extra.progress ?? new TelegramAnswerProgress(),
      onRetryAfter: extra.onRetryAfter ?? (() => {}),
      now: () => NOW
    })

  it('restores an accepted Rich Message thread anchor after indexing fails without reposting', async () => {
    const h = await harness()
    await h.stateStore.bindThread(BOT_ID, {
      conversationId: GROUP,
      botId: 'bot-scout',
      chatId: -100500,
      kind: 'chain',
      rootMessageId: 40,
      messageIds: [40],
      updatedAt: NOW
    })
    await h.stateStore.flush()
    let failedMessageId: number | undefined
    const addSpy = vi
      .spyOn(h.stateStore, 'addMessageToThread')
      .mockImplementationOnce(async (_botId, _conversationId, messageId) => {
        failedMessageId = Array.isArray(messageId) ? messageId[0] : messageId
        throw new Error('state read failed')
      })
    const m = memoryJournal([row('d-1', 'a-1', TABLE, GROUP)])

    await drain(h, m.journal)
    expect(m.sentIds).toEqual([])
    expect(h.calls('sendRichMessage')).toHaveLength(1)
    expect(addSpy).toHaveBeenCalledTimes(1)
    expect(failedMessageId).toBeDefined()

    const recoveredStore = new TelegramStateStore(h.stateStore.path)
    await recoveredStore.load()
    expect(await drain(h, m.journal, { stateStore: recoveredStore })).toBe(true)
    expect(h.calls('sendRichMessage')).toHaveLength(1)
    expect(h.calls('sendMessage')).toHaveLength(0)
    expect(m.sentIds).toEqual(['d-1'])
    expect(recoveredStore.findThreadByReply(BOT_ID, -100500, 40)?.messageIds).toContain(
      failedMessageId!
    )
  })

  it('uses HTTP 429 retry_after backoff and stop even when body error_code is 400', async () => {
    const h = await harness()
    const retries: number[] = []
    h.fake.injectNextError(TOKEN, 'sendRichMessage', {
      status: 429,
      errorCode: 400,
      description: 'Too Many Requests: retry after 60',
      retryAfterSec: 60
    })
    const m = memoryJournal([row('d-1', 'a-1', TABLE), row('d-2', 'a-2', TABLE)])

    expect(await drain(h, m.journal, { onRetryAfter: (ms) => retries.push(ms) })).toBe(false)
    expect(retries).toEqual([60_000])
    expect(h.calls('sendRichMessage')).toHaveLength(1)
    expect(h.calls('sendMessage')).toHaveLength(0)
    expect(m.sentIds).toEqual([])
  })
})
