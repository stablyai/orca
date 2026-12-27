import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { larkConversationExternalId, larkReplyAccount } from '../lark/lark-message-text'
import { LarkReplyDrainer } from '../lark/lark-reply-drainer'
import { LarkStateStore } from '../lark/lark-state-store'
import {
  enqueueFilledJournalConnectorReply,
  fillJournalConnectorReplies,
  recordJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  discardJournalConnectorReplies,
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { ensureJournalConnectorRepliesSchema } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-schema'
import Database from '../sqlite/sync-database'
import {
  telegramConversationExternalId,
  telegramReplyAccount
} from '../telegram/telegram-addressing'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from '../telegram/telegram-reply-drain'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import type { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { dropStaleBindingReplies, type DiscardableReplyJournal } from './disconnect-replies'

const LARK_APP_ID = 'cli_0123456789abcdef'
const LARK_DM_CHAT_ID = 'oc_dm_alpha'

const TG_BOT_ID = '77001122'
const TG_OWNER_ID = 601234
const FIXED_NOW_MS = 1_700_000_000_000

function makeSqliteJournal(cleanups: (() => Promise<void> | void)[]) {
  const db = new Database(':memory:')
  ensureJournalConnectorRepliesSchema(db)
  cleanups.push(() => db.close())
  const journal: DiscardableReplyJournal = {
    read: async (sessionId) => readJournalConnectorReplies(db, sessionId),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, FIXED_NOW_MS) > 0,
    enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
    sent: async (keys) => sentJournalConnectorReplies(db, keys, FIXED_NOW_MS),
    discardAccount: async (account) => discardJournalConnectorReplies(db, account) > 0
  }
  return { db, journal }
}

function recordDelivery(
  db: Database,
  sessionId: string,
  account: string,
  deliveryId: string,
  conversation: { source: 'lark' | 'telegram'; externalId: string },
  bindingId?: string
): void {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [],
    connectorDelivery: {
      account,
      deliveryId,
      conversation,
      ...(bindingId ? { bindingId } : {})
    }
  }
  recordJournalConnectorReplies(db, { sessionId, epoch: 'ep-1' }, `msg:${deliveryId}`, false, body)
}

function fillAnswer(db: Database, account: string, deliveryId: string, prose: string): number {
  return fillJournalConnectorReplies(
    db,
    [{ account, deliveryId, outcome: 'answered', answerDeliveryId: deliveryId, prose }],
    FIXED_NOW_MS
  )
}

function makeGate() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('local connector disconnect reply discard', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.()
    }
  })

  it('discards both open and filled rows for an account and drops only mismatched bindingIds', async () => {
    const { db, journal } = makeSqliteJournal(cleanups)
    const conv = { source: 'lark' as const, externalId: `${LARK_APP_ID}:${LARK_DM_CHAT_ID}` }
    const otherAccount = larkReplyAccount(`${LARK_APP_ID}0`)
    const otherConv = { source: 'lark' as const, externalId: `${LARK_APP_ID}0:${LARK_DM_CHAT_ID}` }
    const account = larkReplyAccount(LARK_APP_ID)

    recordDelivery(db, 's1', account, 'd-open', conv, 'inst-1')
    recordDelivery(db, 's1', account, 'd-filled', conv, 'inst-1')
    recordDelivery(db, 's2', otherAccount, 'd-other', otherConv, 'inst-other')
    fillAnswer(db, account, 'd-filled', 'old answer')
    fillAnswer(db, otherAccount, 'd-other', 'other answer')

    expect(discardJournalConnectorReplies(db, account)).toBe(2)
    expect(readJournalConnectorReplies(db).map((r) => r.deliveryId)).toEqual(['d-other'])

    // Verify dropStaleBindingReplies drops old bindingId rows while keeping current and untagged rows.
    for (const [id, binding] of [
      ['d-stale', 'inst-old'],
      ['d-current', 'inst-new'],
      ['d-legacy', undefined]
    ] as const) {
      recordDelivery(db, 's3', account, id, conv, binding)
      fillAnswer(db, account, id, id)
    }
    const owed = await journal.readOwed(account, null, 10)
    const kept = await dropStaleBindingReplies(journal, owed, 'inst-new')
    expect(kept?.map((r) => r.deliveryId)).toEqual(['d-current', 'd-legacy'])
    expect((await journal.readOwed(account, null, 10)).map((r) => r.deliveryId)).toEqual([
      'd-current',
      'd-legacy'
    ])
  })

  it('skips stale-binding deletion when an in-flight Telegram or Lark drain is superseded by a reconnect', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-drain-guard-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const { db, journal } = makeSqliteJournal(cleanups)

    // 1) Telegram: detach + reattach while readOwed is in flight must not delete new installation's row.
    const tgAccount = telegramReplyAccount(TG_BOT_ID)
    const tgExternalId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: TG_OWNER_ID,
      kind: 'dm'
    })
    const tgReadGate = makeGate()
    const gatedTgJournal: DiscardableReplyJournal = {
      ...journal,
      readOwed: async (account, after, limit) => {
        await tgReadGate.promise
        return journal.readOwed(account, after, limit)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal client identity stubs for stale-drain ownership test.
    const tgClient1 = { sendMessage: vi.fn() } as unknown as TelegramBotApiClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal client identity stubs for stale-drain ownership test.
    const tgClient2 = { sendMessage: vi.fn() } as unknown as TelegramBotApiClient
    let activeTgClient = tgClient1
    let activeTgInstall = 'tg-inst-1'
    const tgDrain = drainTelegramOutboxForBot({
      journal: gatedTgJournal,
      telegramBotId: TG_BOT_ID,
      getInstallationId: () => activeTgInstall,
      getClient: () => activeTgClient,
      client: tgClient1,
      stateStore: new TelegramStateStore(join(dir, 'tg-state.json')),
      getBot: () => makeTestBot({ id: 'bot-atlas', name: 'Atlas' }),
      finishSlot: async () => undefined,
      progress: new TelegramAnswerProgress(),
      now: () => FIXED_NOW_MS
    })
    activeTgClient = tgClient2
    activeTgInstall = 'tg-inst-2'
    recordDelivery(
      db,
      'sess-tg-new',
      tgAccount,
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:901`,
      { source: 'telegram', externalId: tgExternalId },
      'tg-inst-2'
    )
    fillAnswer(db, tgAccount, `tg:${TG_BOT_ID}:${TG_OWNER_ID}:901`, 'NEW TG ANSWER')
    tgReadGate.resolve()
    expect(await tgDrain).toBe(false)
    expect(readJournalConnectorReplies(db).map((r) => r.deliveryId)).toEqual([
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:901`
    ])

    // 2) Lark: disconnect + reconnect while readOwed is in flight must not delete new installation's row.
    const larkAccount = larkReplyAccount(LARK_APP_ID)
    const larkExternalId = larkConversationExternalId(LARK_APP_ID, LARK_DM_CHAT_ID)
    const larkReadGate = makeGate()
    const gatedLarkJournal: DiscardableReplyJournal = {
      ...journal,
      readOwed: async (account, after, limit) => {
        await larkReadGate.promise
        return journal.readOwed(account, after, limit)
      }
    }
    let activeLarkInstall = 'lark-inst-1'
    const drainer = new LarkReplyDrainer({
      stateStore: new LarkStateStore(join(dir, 'lark-state.json')),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal client stub for stale-drain ownership test.
      getClient: () => ({ sendMessage: vi.fn() }) as unknown as never,
      listConnectedAppIds: () => [LARK_APP_ID],
      getInstallationId: () => activeLarkInstall,
      getBotNameForApp: () => 'Atlas',
      replyJournal: () => gatedLarkJournal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => undefined
    })
    cleanups.push(() => drainer.stop())
    const larkDrain = drainer.drain(LARK_APP_ID)
    drainer.clearApp(LARK_APP_ID)
    activeLarkInstall = 'lark-inst-2'
    recordDelivery(
      db,
      'sess-lark-new',
      larkAccount,
      'om_new_install_901',
      { source: 'lark', externalId: larkExternalId },
      'lark-inst-2'
    )
    fillAnswer(db, larkAccount, 'om_new_install_901', 'NEW LARK ANSWER')
    larkReadGate.resolve()
    await larkDrain
    expect(readJournalConnectorReplies(db).map((r) => r.deliveryId)).toContain('om_new_install_901')
  })
})
