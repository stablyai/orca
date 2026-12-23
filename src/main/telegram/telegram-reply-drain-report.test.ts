import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { createTelegramTurnUi, finishTelegramTurns } from './telegram-bridge-slots'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from './telegram-reply-drain'
import { TelegramStateStore } from './telegram-state-store'

const TG_BOT_ID = '100001001'
const TG_TOKEN = `${TG_BOT_ID}:TEST_ONLY_scout_${'a'.repeat(20)}`
const FIXED_NOW_MS = 1_700_000_100_000

describe('drainTelegramOutboxForBot report rows', () => {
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

  it('does not close a queued message slot when draining a report reply row', async () => {
    const fake = new FakeTelegramServer()
    await fake.start()
    servers.push(fake)
    fake.registerBot(TG_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    const dir = mkdtempSync(join(tmpdir(), 'tg-report-drain-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: TG_TOKEN, apiBaseUrl: fake.baseUrl })
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: 'ws-scout' })
    const rows: JournalConnectorReplyRow[] = [
      {
        account: telegramReplyAccount(TG_BOT_ID),
        deliveryId: 'report:abc123',
        conversation: { source: 'telegram', externalId: `telegram:${TG_BOT_ID}:500001:dm` },
        sessionId: 's-1',
        epoch: '',
        messageId: '',
        queued: false,
        fill: {
          answerDeliveryId: 'report:abc123',
          outcome: 'answered',
          prose: 'Background report ready',
          filledAt: FIXED_NOW_MS
        }
      }
    ]
    const finishSlot = vi.fn(async () => undefined)
    await drainTelegramOutboxForBot({
      journal: {
        read: async () => [],
        fillOutcomes: async () => false,
        readOwed: async () => rows.splice(0),
        sent: async () => undefined
      },
      telegramBotId: TG_BOT_ID,
      client,
      stateStore,
      getBot: () => bot,
      finishSlot,
      progress: new TelegramAnswerProgress(),
      now: () => FIXED_NOW_MS
    })
    expect(finishSlot).not.toHaveBeenCalled()
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          String(c.body.text ?? '').includes('Background report ready')
      )
    ).toBe(true)
  })

  it('resumes persisted send progress across a restart after crash before journal.sent or mid-multi-chunk', async () => {
    const fake = new FakeTelegramServer()
    await fake.start()
    servers.push(fake)
    fake.registerBot(TG_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    const dir = mkdtempSync(join(tmpdir(), 'tg-crash-drain-'))
    dirs.push(dir)
    const statePath = join(dir, 'state.json')
    const stateStore = new TelegramStateStore(statePath)
    const client = new TelegramBotApiClient({ token: TG_TOKEN, apiBaseUrl: fake.baseUrl })
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: 'ws-scout' })
    const makeRow = (deliveryId: string, answerDeliveryId: string, prose: string) => ({
      account: telegramReplyAccount(TG_BOT_ID),
      deliveryId,
      conversation: { source: 'telegram', externalId: `telegram:${TG_BOT_ID}:500001:dm` },
      sessionId: 's-1',
      epoch: '',
      messageId: deliveryId,
      queued: false,
      fill: { answerDeliveryId, outcome: 'answered' as const, prose, filledAt: FIXED_NOW_MS }
    })

    // 1) Crash after sendMessage succeeds and before journal.sent completes.
    const rows = [makeRow('d-crash-1', 'ans-crash-1', 'Quarterly report posted once.')]
    let failSentOnce = true
    const sentIds: string[] = []
    const journal = {
      read: async () => [],
      readOwed: async () => rows.filter((r) => !sentIds.includes(r.deliveryId)),
      fillOutcomes: async () => true,
      sent: async (keys: readonly { deliveryId: string }[]) => {
        if (failSentOnce) {
          failSentOnce = false
          throw new Error('simulated_crash_before_sent')
        }
        sentIds.push(...keys.map((k) => k.deliveryId))
      }
    }
    await drainTelegramOutboxForBot({
      journal,
      telegramBotId: TG_BOT_ID,
      client,
      stateStore,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      now: () => FIXED_NOW_MS
    })
    expect(sentIds).toEqual([])

    // Fresh store + progress simulates a full process restart.
    const restartedStore = new TelegramStateStore(statePath)
    await drainTelegramOutboxForBot({
      journal,
      telegramBotId: TG_BOT_ID,
      client,
      stateStore: restartedStore,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      now: () => FIXED_NOW_MS + 5_000
    })
    expect(sentIds).toEqual(['d-crash-1'])
    const sentTexts = () =>
      fake.recordedCalls
        .filter((c) => c.method === 'sendMessage')
        .map((c) => String(c.body.text ?? ''))
    expect(sentTexts().filter((t) => t.includes('Quarterly report posted once.'))).toHaveLength(1)

    // 2) Crash mid-multi-chunk send: chunk 1 posts, chunk 2 fails, restart sends only chunk 2.
    const multiRows = [
      makeRow('d-multi-1', 'ans-multi-1', `${'A'.repeat(3_500)}\n\n${'B'.repeat(3_500)}`)
    ]
    const multiSent: string[] = []
    const multiJournal = {
      read: async () => [],
      readOwed: async () => multiRows.filter((r) => !multiSent.includes(r.deliveryId)),
      fillOutcomes: async () => true,
      sent: async (keys: readonly { deliveryId: string }[]) => {
        multiSent.push(...keys.map((k) => k.deliveryId))
      }
    }
    let sendCount = 0
    const origSend = client.sendMessageWithHtmlFallback.bind(client)
    vi.spyOn(client, 'sendMessageWithHtmlFallback').mockImplementation(async (params) => {
      sendCount += 1
      if (sendCount === 2) {
        throw new Error('simulated_crash_mid_chunks')
      }
      return origSend(params)
    })
    await drainTelegramOutboxForBot({
      journal: multiJournal,
      telegramBotId: TG_BOT_ID,
      client,
      stateStore: restartedStore,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      now: () => FIXED_NOW_MS + 10_000
    })
    await restartedStore.flush()
    expect(multiSent).toEqual([])

    const afterMultiRestart = new TelegramStateStore(statePath)
    await drainTelegramOutboxForBot({
      journal: multiJournal,
      telegramBotId: TG_BOT_ID,
      client,
      stateStore: afterMultiRestart,
      getBot: () => bot,
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      now: () => FIXED_NOW_MS + 15_000
    })
    expect(multiSent).toEqual(['d-multi-1'])
    expect(sentTexts().filter((t) => t.includes('AAAA'))).toHaveLength(1)
    expect(sentTexts().filter((t) => t.includes('BBBB'))).toHaveLength(1)
  })

  it('quotes each answered message by its own delivery id when two messages share one status slot', async () => {
    const fake = new FakeTelegramServer()
    await fake.start()
    servers.push(fake)
    fake.registerBot(TG_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'tg-shared-slot-quote-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: TG_TOKEN, apiBaseUrl: fake.baseUrl })
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: 'ws-scout' })
    const groupId = `telegram:${TG_BOT_ID}:-100500:chain:40`
    const groupTarget = {
      telegramBotId: TG_BOT_ID,
      chatId: -100500,
      kind: 'chain' as const,
      rootMessageId: 40
    }
    const slots = createTelegramTurnUi({ stateStore, now: () => FIXED_NOW_MS })
    try {
      const idA = `tg:${TG_BOT_ID}:-100500:10`
      const idB = `tg:${TG_BOT_ID}:-100500:11`
      const slot = await slots.open({
        accountId: TG_BOT_ID,
        externalId: groupId,
        deliveryId: idA,
        meta: { client, target: groupTarget, replyToMessageId: 10 }
      })
      expect(await slots.joinSlot(slot, idB)).toBe(true)

      const makeGroupRow = (
        deliveryId: string,
        answerDeliveryId: string,
        prose: string
      ): JournalConnectorReplyRow => ({
        account: telegramReplyAccount(TG_BOT_ID),
        deliveryId,
        conversation: { source: 'telegram', externalId: groupId },
        sessionId: 's-1',
        epoch: 'e-1',
        messageId: `m-${deliveryId}`,
        queued: false,
        fill: { answerDeliveryId, outcome: 'answered', prose, filledAt: FIXED_NOW_MS }
      })
      const drainOne = async (r: JournalConnectorReplyRow) => {
        const owed = [r]
        await drainTelegramOutboxForBot({
          journal: {
            read: async () => [],
            fillOutcomes: async () => false,
            readOwed: async () => owed.splice(0),
            sent: async () => undefined
          },
          telegramBotId: TG_BOT_ID,
          client,
          stateStore,
          getBot: () => bot,
          finishSlot: (id, count, ids) => finishTelegramTurns(slots, id, count, ids),
          progress: new TelegramAnswerProgress(),
          now: () => FIXED_NOW_MS
        })
      }

      await drainOne(makeGroupRow(idA, 'ans-10', 'Answer A'))
      expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage')).toHaveLength(0)

      await drainOne(makeGroupRow(idB, 'ans-11', 'Answer B'))
      expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage')).toHaveLength(1)

      const replyTarget = (p: unknown): number | undefined =>
        typeof p === 'object' && p !== null && 'message_id' in p && typeof p.message_id === 'number'
          ? p.message_id
          : undefined
      const answers = fake.recordedCalls
        .filter((c) => c.method === 'sendMessage' && c.body.text !== 'Working on it…')
        .map((c) => [
          String(c.body.text ?? '').split('\n')[0],
          replyTarget(c.body.reply_parameters)
        ])
      expect(answers).toEqual([
        ['Answer A', 10],
        ['Answer B', 11]
      ])
    } finally {
      slots.clearAccount()
    }
  })
})
