import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { telegramReplyAccount } from './telegram-bridge'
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
})
