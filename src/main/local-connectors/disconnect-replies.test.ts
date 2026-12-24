import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  enqueueLocalPostRow,
  queueLocalReply
} from '../external-conversations/local-connector-replies'
import { LocalTurnReplyQueue } from '../external-conversations/local-turn-reply-queue'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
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
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import {
  telegramConversationExternalId,
  telegramReplyAccount
} from '../telegram/telegram-addressing'
import { TelegramCredentialStore } from '../telegram/telegram-credential-store'
import { TelegramHostService } from '../telegram/telegram-host-service'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from '../telegram/telegram-reply-drain'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import type { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { dropStaleBindingReplies, type DiscardableReplyJournal } from './disconnect-replies'

const LARK_APP_ID = 'cli_0123456789abcdef'
const LARK_OWNER_ID = 'ou_owner_alpha'
const LARK_BOT_OPEN_ID = 'ou_bot_alpha'
const LARK_DM_CHAT_ID = 'oc_dm_alpha'

const TG_BOT_ID = '77001122'
const TG_TOKEN = `${TG_BOT_ID}:TEST_ONLY_disconnect_${'a'.repeat(20)}`
const TG_OWNER_ID = 601234
const FIXED_NOW_MS = 1_700_000_000_000
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function installPlaintextSecretStore(cleanups: (() => Promise<void> | void)[]): void {
  const prev = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
  setSecretStore({
    isEncryptionAvailable: () => false,
    describeProtectionGap: () => null,
    encryptString: () => {
      throw new Error('unused')
    },
    decryptString: () => {
      throw new Error('unused')
    }
  })
  cleanups.push(() => {
    if (prev) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, prev)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
  })
}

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

function makeSeam(db: Database) {
  const cancels: unknown[] = []
  const started: {
    externalId: string
    deliveryId: string
    account: string
    bindingId?: string
  }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real-wiring seam stub recording deliveries into SQLite.
  const seam = {
    receipts: { known: () => false },
    watch: () => () => {},
    linkedChat: () => null,
    start: async (
      _h: unknown,
      key: { source: 'lark' | 'telegram'; externalId: string },
      deliveryId: string,
      input: { reply?: { account: string; bindingId?: string } }
    ) => {
      const { account, bindingId } = input.reply!
      started.push({ externalId: key.externalId, deliveryId, account, bindingId })
      recordDelivery(db, `sess-${deliveryId}`, account, deliveryId, key, bindingId)
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async () => ({ outcome: 'accepted' as const }),
    cancel: async (...args: unknown[]) => {
      cancels.push(args)
      return { outcome: 'accepted' as const }
    }
  } as unknown as ExternalConversationSeam
  return { seam, started, cancels }
}

const pushLarkText = (server: FakeLarkServer, messageId: string, text: string) =>
  server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
    sender: { sender_id: { open_id: LARK_OWNER_ID }, sender_type: 'user' },
    message: {
      message_id: messageId,
      chat_id: LARK_DM_CHAT_ID,
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text })
    }
  })

const pushTgText = (fake: FakeTelegramServer, updateId: number, msgId: number, text: string) =>
  fake.pushUpdate(TG_TOKEN, {
    update_id: updateId,
    message: {
      message_id: msgId,
      date: FIXED_NOW_SEC,
      chat: { id: TG_OWNER_ID, type: 'private' },
      from: { id: TG_OWNER_ID, is_bot: false, first_name: 'Owner' },
      text
    }
  })

const hasLarkOp = (server: FakeLarkServer, text: string) =>
  server.ops.some((op) => JSON.stringify(op).includes(text))

const hasTgSend = (fake: FakeTelegramServer, text: string) =>
  fake.recordedCalls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes(text))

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

  it('Lark: drops pending and late answers across disconnect, reconnect (same/different bot), restart, and forgetBot, while normal turns deliver', async () => {
    installPlaintextSecretStore(cleanups)
    const dir = mkdtempSync(join(tmpdir(), 'lark-disconnect-replies-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_alpha',
      botOpenId: LARK_BOT_OPEN_ID,
      botName: 'Atlas'
    })
    await server.start()
    cleanups.push(() => server.close())

    const { db, journal } = makeSqliteJournal(cleanups)
    const { seam, started, cancels } = makeSeam(db)

    const bots: Bot[] = [
      makeTestBot({ id: 'bot-atlas', name: 'Atlas' }),
      makeTestBot({ id: 'bot-nova', name: 'Nova' })
    ]
    const credPath = join(dir, 'apps.enc')
    const statePath = join(dir, 'lark-state.json')
    const makeService = () => {
      const svc = new LarkHostService({
        userDataPath: dir,
        getBots: () => bots,
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal,
        credentialStore: new LarkCredentialStore(credPath),
        stateStore: new LarkStateStore(statePath),
        isEnabled: () => true,
        domainOverride: server.baseUrl
      })
      cleanups.push(() => svc.stop())
      return svc
    }

    const larkCred = (botId: string, botName: string) => ({
      appId: LARK_APP_ID,
      appSecret: 'sec_alpha',
      region: 'lark' as const,
      botId,
      ownerOpenId: LARK_OWNER_ID,
      botOpenId: LARK_BOT_OPEN_ID,
      botName
    })
    const service1 = makeService()
    const cred1 = await service1.credentialStore.saveApp(larkCred('bot-atlas', 'Atlas'))
    await service1.start()
    await server.waitForClient(LARK_APP_ID)

    // 1) Normal turn with no disconnect delivers its answer.
    await pushLarkText(server, 'om_normal_1', 'normal turn')
    await vi.waitFor(() => expect(started).toHaveLength(1))
    expect(started[0]!.bindingId).toBe(cred1.installationId)
    fillAnswer(db, started[0]!.account, 'om_normal_1', 'NORMAL LARK ANSWER')
    service1.repliesFilled()
    await vi.waitFor(() => expect(hasLarkOp(server, 'NORMAL LARK ANSWER')).toBe(true))

    // 2) Start a turn, explicitly disconnect mid-turn.
    await pushLarkText(server, 'om_midturn_1', 'midturn question')
    await vi.waitFor(() => expect(started).toHaveLength(2))
    const midturn = started[1]!
    const opsBeforeDisconnect = server.ops.length
    const deletedReactionsBefore = server.deletedReactions.length

    await service1.disconnectApp(LARK_APP_ID, { deleteCredentials: true })

    // Only pending answers are dropped; running turn, stuck card, and reactions are untouched.
    expect(cancels).toHaveLength(0)
    expect(server.ops.slice(opsBeforeDisconnect)).toHaveLength(0)
    expect(server.deletedReactions).toHaveLength(deletedReactionsBefore)
    expect(readJournalConnectorReplies(db)).toHaveLength(0)

    // 3) Turn finishes AFTER disconnect: original fill updates 0 rows, and a late mid-dispatch row
    // stamped with the old installationId is fenced out on reconnect.
    expect(fillAnswer(db, midturn.account, 'om_midturn_1', 'STALE ANSWER ONE')).toBe(0)
    const dmExternalId = larkConversationExternalId(LARK_APP_ID, LARK_DM_CHAT_ID)
    recordDelivery(
      db,
      'sess-late',
      midturn.account,
      'om_late_race',
      { source: 'lark', externalId: dmExternalId },
      midturn.bindingId
    )
    fillAnswer(db, midturn.account, 'om_late_race', 'STALE LATE RACE ANSWER')
    // Pre-filled rows written AFTER disconnect (mid-turn `orca bot reply`, report turn end, proactive post)
    // are stamped with a disconnected bindingId so reconnecting never posts them.
    await queueLocalReply(journal, {
      paneKey: 'chat:sess-om_midturn_1',
      replyId: 'lark-reply-after-disconnect',
      key: { source: 'lark', externalId: dmExternalId },
      text: 'STALE LARK MIDTURN BOT REPLY',
      turnId: FIXED_NOW_MS
    })
    const larkReportQueue = new LocalTurnReplyQueue({ journal: () => journal })
    cleanups.push(() => larkReportQueue.dispose())
    await larkReportQueue.persistWatched({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: dmExternalId },
      paneKey: 'chat:sess-om_midturn_1',
      worktreeId: 'wt-lark',
      turnId: FIXED_NOW_MS,
      stopReason: 'success',
      origin: 'delivery',
      at: FIXED_NOW_MS,
      lastAssistantMessage: 'STALE LARK REPORT END'
    })
    await enqueueLocalPostRow(journal, {
      account: larkReplyAccount(LARK_APP_ID),
      postId: 'lark-post-after-disconnect',
      conversation: { source: 'lark', externalId: dmExternalId },
      sessionId: 'sess-lark-post',
      text: 'STALE LARK POST ROW'
    })
    expect(readJournalConnectorReplies(db).every((r) => Boolean(r.bindingId))).toBe(true)

    // 4) Reconnect same app to the SAME bot -> fresh installationId, nothing old is posted.
    const cred2 = await service1.credentialStore.saveApp(larkCred('bot-atlas', 'Atlas'))
    expect(cred2.installationId).not.toBe(cred1.installationId)
    await service1.connectApp(cred2)
    await server.waitForClient(LARK_APP_ID)
    await service1.bridge.drainReplies(LARK_APP_ID)
    expect(JSON.stringify(server.ops)).not.toContain('STALE ANSWER ONE')
    expect(JSON.stringify(server.ops)).not.toContain('STALE LATE RACE ANSWER')
    expect(JSON.stringify(server.ops)).not.toContain('STALE LARK MIDTURN BOT REPLY')
    expect(JSON.stringify(server.ops)).not.toContain('STALE LARK REPORT END')
    expect(JSON.stringify(server.ops)).not.toContain('STALE LARK POST ROW')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)

    // A normal mid-turn `orca bot reply` while connected IS stamped with cred2 and delivers.
    await queueLocalReply(journal, {
      paneKey: 'chat:sess-connected-lark',
      replyId: 'lark-reply-while-connected',
      key: { source: 'lark', externalId: dmExternalId },
      text: 'NORMAL LARK MIDTURN BOT REPLY',
      turnId: FIXED_NOW_MS + 1
    })
    service1.repliesFilled()
    await vi.waitFor(() => expect(hasLarkOp(server, 'NORMAL LARK MIDTURN BOT REPLY')).toBe(true))

    // 5) Disconnect and reconnect same app to a DIFFERENT bot -> a late row from cred2 is also dropped.
    await service1.disconnectApp(LARK_APP_ID, { deleteCredentials: true })
    recordDelivery(
      db,
      'sess-late-2',
      larkReplyAccount(LARK_APP_ID),
      'om_late_race_2',
      { source: 'lark', externalId: dmExternalId },
      cred2.installationId
    )
    fillAnswer(db, larkReplyAccount(LARK_APP_ID), 'om_late_race_2', 'STALE DIFFERENT BOT ANSWER')
    const cred3 = await service1.credentialStore.saveApp(larkCred('bot-nova', 'Nova'))
    await service1.connectApp(cred3)
    await server.waitForClient(LARK_APP_ID)
    await service1.bridge.drainReplies(LARK_APP_ID)
    expect(JSON.stringify(server.ops)).not.toContain('STALE DIFFERENT BOT ANSWER')

    // 6) Restart in between (fresh LarkHostService reading persisted apps.enc):
    // a late row from cred1 still never posts, while an undelivered row from cred3 DOES deliver!
    recordDelivery(
      db,
      'sess-late-restart',
      larkReplyAccount(LARK_APP_ID),
      'om_late_restart',
      { source: 'lark', externalId: dmExternalId },
      cred1.installationId
    )
    recordDelivery(
      db,
      'sess-keep-restart',
      larkReplyAccount(LARK_APP_ID),
      'om_keep_restart',
      { source: 'lark', externalId: dmExternalId },
      cred3.installationId
    )
    fillAnswer(db, larkReplyAccount(LARK_APP_ID), 'om_late_restart', 'STALE ACROSS RESTART')
    fillAnswer(db, larkReplyAccount(LARK_APP_ID), 'om_keep_restart', 'CURRENT ACROSS RESTART')

    service1.stop()
    const service2 = makeService()
    await service2.start()
    await server.waitForClient(LARK_APP_ID)
    await vi.waitFor(() => expect(hasLarkOp(server, 'CURRENT ACROSS RESTART')).toBe(true))
    expect(JSON.stringify(server.ops)).not.toContain('STALE ACROSS RESTART')

    // 7) Holding journal discard open during disconnectApp while reconnecting keeps new credential & connection and drops old reply.
    recordDelivery(
      db,
      'sess-lark-old-overlap',
      larkReplyAccount(LARK_APP_ID),
      'om_old_overlap',
      { source: 'lark', externalId: dmExternalId },
      cred3.installationId
    )
    fillAnswer(db, larkReplyAccount(LARK_APP_ID), 'om_old_overlap', 'OLD LARK OVERLAP')
    const larkDiscardEntered = makeGate()
    const larkDiscardGate = makeGate()
    const realLarkDiscard = journal.discardAccount!.bind(journal)
    vi.spyOn(journal, 'discardAccount').mockImplementationOnce(async (acct) => {
      larkDiscardEntered.resolve()
      await larkDiscardGate.promise
      return realLarkDiscard(acct)
    })
    const overlappingLarkDisconnect = service2.disconnectApp(LARK_APP_ID, {
      deleteCredentials: true
    })
    await larkDiscardEntered.promise
    const cred4 = await service2.credentialStore.saveApp(larkCred('bot-nova', 'Nova'))
    await service2.connectApp(cred4)
    await server.waitForClient(LARK_APP_ID)
    larkDiscardGate.resolve()
    await overlappingLarkDisconnect
    expect((await service2.credentialStore.getApp(LARK_APP_ID))?.installationId).toBe(
      cred4.installationId
    )
    expect(service2.getRestClient(LARK_APP_ID)).not.toBeNull()
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
    expect(JSON.stringify(server.ops)).not.toContain('OLD LARK OVERLAP')
    await queueLocalReply(journal, {
      paneKey: 'chat:sess-overlap-lark',
      replyId: 'lark-overlap-reply',
      key: { source: 'lark', externalId: dmExternalId },
      text: 'OVERLAP LARK NEW CONNECTION REPLY',
      turnId: FIXED_NOW_MS + 2
    })
    service2.repliesFilled()
    await vi.waitFor(() =>
      expect(hasLarkOp(server, 'OVERLAP LARK NEW CONNECTION REPLY')).toBe(true)
    )

    // 8) forgetBot also discards pending replies.
    recordDelivery(
      db,
      'sess-forget',
      larkReplyAccount(LARK_APP_ID),
      'om_forget_1',
      { source: 'lark', externalId: dmExternalId },
      cred4.installationId
    )
    await service2.forgetBot('bot-nova')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
  })

  it('Telegram: drops pending and late answers across detachBot, reconnect (same/different bot), restart, and forgetBot, while normal turns deliver', async () => {
    installPlaintextSecretStore(cleanups)
    const dir = mkdtempSync(join(tmpdir(), 'tg-disconnect-replies-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const fake = new FakeTelegramServer()
    fake.registerBot(TG_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      username: 'atlas_test_bot',
      first_name: 'Atlas'
    })
    await fake.start()
    cleanups.push(() => fake.close())

    const { db, journal } = makeSqliteJournal(cleanups)
    const { seam, started, cancels } = makeSeam(db)

    const bots = [
      makeTestBot({ id: 'bot-atlas', name: 'Atlas' }),
      makeTestBot({ id: 'bot-nova', name: 'Nova' })
    ]
    const credPath = join(dir, 'bots.enc')
    const statePath = join(dir, 'state.json')
    const makeHost = () => {
      const host = new TelegramHostService({
        userDataPath: dir,
        getBots: () => bots,
        seam: () => seam,
        host: () => ({}),
        replyJournal: () => journal,
        credentialStore: new TelegramCredentialStore(credPath),
        stateStore: new TelegramStateStore(statePath),
        isEnabled: () => true,
        apiBaseUrl: fake.baseUrl,
        now: () => FIXED_NOW_MS
      })
      cleanups.push(() => host.stop())
      return host
    }

    const baseCred = (botId: string) => ({
      telegramBotId: TG_BOT_ID,
      botToken: TG_TOKEN,
      botUsername: 'atlas_test_bot',
      botName: 'Atlas',
      botId,
      ownerUserId: String(TG_OWNER_ID),
      updatedAt: '2026-12-21T00:00:00.000Z'
    })

    const host1 = makeHost()
    await host1.start()
    await host1.attachBot(baseCred('bot-atlas'))
    const install1 = host1.getCredential(TG_BOT_ID)?.installationId
    expect(install1).toBeTruthy()

    // 1) Normal turn with no disconnect delivers its answer.
    pushTgText(fake, 1, 101, 'normal telegram turn')
    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 3000 })
    expect(started[0]!.bindingId).toBe(install1)
    fillAnswer(db, started[0]!.account, started[0]!.deliveryId, 'NORMAL TELEGRAM ANSWER')
    host1.repliesFilled()
    await vi.waitFor(() => expect(hasTgSend(fake, 'NORMAL TELEGRAM ANSWER')).toBe(true))

    // 2) Start a turn, detach mid-turn.
    pushTgText(fake, 2, 102, 'midturn telegram question')
    await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 3000 })
    const midturn = started[1]!
    const deletesBefore = fake.recordedCalls.filter((c) => c.method === 'deleteMessage').length

    await host1.detachBot(TG_BOT_ID)

    // Running turn and status message are untouched; pending journal rows are dropped.
    expect(cancels).toHaveLength(0)
    expect(fake.recordedCalls.filter((c) => c.method === 'deleteMessage')).toHaveLength(
      deletesBefore
    )
    expect(readJournalConnectorReplies(db)).toHaveLength(0)

    // 3) Turn finishes AFTER disconnect: original fill updates 0 rows, and a late mid-dispatch row
    // stamped with the old installationId is fenced out on reconnect.
    expect(fillAnswer(db, midturn.account, midturn.deliveryId, 'STALE TG ANSWER')).toBe(0)
    const dmExternalId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: TG_OWNER_ID,
      kind: 'dm'
    })
    recordDelivery(
      db,
      'sess-tg-late',
      midturn.account,
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:199`,
      { source: 'telegram', externalId: dmExternalId },
      midturn.bindingId
    )
    fillAnswer(db, midturn.account, `tg:${TG_BOT_ID}:${TG_OWNER_ID}:199`, 'STALE TG LATE RACE')
    // Pre-filled rows written AFTER detachBot (mid-turn `orca bot reply`, report turn end, proactive post)
    // are stamped with a disconnected bindingId so reconnecting never posts them.
    await queueLocalReply(journal, {
      paneKey: 'chat:sess-tg-midturn',
      replyId: 'tg-reply-after-disconnect',
      key: { source: 'telegram', externalId: dmExternalId },
      text: 'STALE TG MIDTURN BOT REPLY',
      turnId: FIXED_NOW_MS
    })
    const tgReportQueue = new LocalTurnReplyQueue({ journal: () => journal })
    cleanups.push(() => tgReportQueue.dispose())
    await tgReportQueue.persistWatched({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: dmExternalId },
      paneKey: 'chat:sess-tg-midturn',
      worktreeId: 'wt-tg',
      turnId: FIXED_NOW_MS,
      stopReason: 'success',
      origin: 'delivery',
      at: FIXED_NOW_MS,
      lastAssistantMessage: 'STALE TG REPORT END'
    })
    await enqueueLocalPostRow(journal, {
      account: telegramReplyAccount(TG_BOT_ID),
      postId: 'tg-post-after-disconnect',
      conversation: { source: 'telegram', externalId: dmExternalId },
      sessionId: 'sess-tg-post',
      text: 'STALE TG POST ROW'
    })
    expect(readJournalConnectorReplies(db).every((r) => Boolean(r.bindingId))).toBe(true)

    // 4) Reconnect same bot -> fresh installationId, nothing old is posted.
    await host1.attachBot(baseCred('bot-atlas'))
    const install2 = host1.getCredential(TG_BOT_ID)?.installationId
    expect(install2).toBeTruthy()
    expect(install2).not.toBe(install1)
    await host1.bridge.drainReplies(TG_BOT_ID)
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG ANSWER')
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG LATE RACE')
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG MIDTURN BOT REPLY')
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG REPORT END')
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG POST ROW')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)

    // A normal mid-turn `orca bot reply` while connected IS stamped with install2 and delivers.
    await queueLocalReply(journal, {
      paneKey: 'chat:sess-connected-tg',
      replyId: 'tg-reply-while-connected',
      key: { source: 'telegram', externalId: dmExternalId },
      text: 'NORMAL TG MIDTURN BOT REPLY',
      turnId: FIXED_NOW_MS + 1
    })
    host1.repliesFilled()
    await vi.waitFor(() => expect(hasTgSend(fake, 'NORMAL TG MIDTURN BOT REPLY')).toBe(true))

    // 5) Detach and reconnect to a DIFFERENT bot -> late row from install2 is dropped.
    await host1.detachBot(TG_BOT_ID)
    recordDelivery(
      db,
      'sess-tg-late-2',
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:200`,
      { source: 'telegram', externalId: dmExternalId },
      install2
    )
    fillAnswer(
      db,
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:200`,
      'STALE TG DIFFERENT BOT'
    )
    await host1.attachBot(baseCred('bot-nova'))
    const install3 = host1.getCredential(TG_BOT_ID)?.installationId
    expect(install3).toBeTruthy()
    expect(install3).not.toBe(install2)
    await host1.bridge.drainReplies(TG_BOT_ID)
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG DIFFERENT BOT')

    // 6) Restart in between (fresh TelegramHostService loading bots.enc):
    // a stale row from install1 still never posts, while an undelivered row from install3 DOES deliver.
    recordDelivery(
      db,
      'sess-tg-stale-restart',
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:201`,
      { source: 'telegram', externalId: dmExternalId },
      install1
    )
    recordDelivery(
      db,
      'sess-tg-keep-restart',
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:202`,
      { source: 'telegram', externalId: dmExternalId },
      install3
    )
    fillAnswer(
      db,
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:201`,
      'STALE TG ACROSS RESTART'
    )
    fillAnswer(
      db,
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:202`,
      'CURRENT TG ACROSS RESTART'
    )

    host1.stop()
    const host2 = makeHost()
    await host2.start()
    await vi.waitFor(() => expect(hasTgSend(fake, 'CURRENT TG ACROSS RESTART')).toBe(true))
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG ACROSS RESTART')

    // 7) Holding journal discard open during detachBot while reconnecting keeps new credential & poller and drops old reply.
    recordDelivery(
      db,
      'sess-tg-old-overlap',
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:299`,
      { source: 'telegram', externalId: dmExternalId },
      install3
    )
    fillAnswer(
      db,
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:299`,
      'OLD TG OVERLAP'
    )
    const tgDiscardEntered = makeGate()
    const tgDiscardGate = makeGate()
    const realTgDiscard = journal.discardAccount!.bind(journal)
    vi.spyOn(journal, 'discardAccount').mockImplementationOnce(async (acct) => {
      tgDiscardEntered.resolve()
      await tgDiscardGate.promise
      return realTgDiscard(acct)
    })
    let tgStopCalled = false
    const tgPurgeDone = makeGate()
    const realTgStop = host2.poller.stopBot.bind(host2.poller)
    vi.spyOn(host2.poller, 'stopBot').mockImplementationOnce((id) => {
      tgStopCalled = true
      return realTgStop(id)
    })
    const realTgPurge = host2.stateStore.purgeBot.bind(host2.stateStore)
    vi.spyOn(host2.stateStore, 'purgeBot').mockImplementationOnce(async (id) => {
      await realTgPurge(id)
      tgPurgeDone.resolve()
    })
    const overlappingTgDetach = host2.detachBot(TG_BOT_ID)
    await tgDiscardEntered.promise
    if (tgStopCalled) {
      await tgPurgeDone.promise
    }
    await host2.attachBot(baseCred('bot-nova'))
    const install4 = host2.getCredential(TG_BOT_ID)?.installationId
    tgDiscardGate.resolve()
    await overlappingTgDetach
    expect((await host2.credentialStore.getBot(TG_BOT_ID))?.installationId).toBe(install4)
    expect(host2.getPollerDiagnostics(TG_BOT_ID).pollState).not.toBe('disconnected')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('OLD TG OVERLAP')
    await queueLocalReply(journal, {
      paneKey: 'chat:sess-overlap-tg',
      replyId: 'tg-overlap-reply',
      key: { source: 'telegram', externalId: dmExternalId },
      text: 'OVERLAP TG NEW CONNECTION REPLY',
      turnId: FIXED_NOW_MS + 2
    })
    host2.repliesFilled()
    await vi.waitFor(() => expect(hasTgSend(fake, 'OVERLAP TG NEW CONNECTION REPLY')).toBe(true))

    // 8) forgetBot also discards pending replies (both active and stored-only).
    recordDelivery(
      db,
      'sess-tg-forget',
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:203`,
      { source: 'telegram', externalId: dmExternalId },
      host2.getCredential(TG_BOT_ID)?.installationId
    )
    await host2.forgetBot('bot-nova')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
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
