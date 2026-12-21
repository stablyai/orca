import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from '../lark/lark-message-text'
import { LarkStateStore } from '../lark/lark-state-store'
import {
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
import { TelegramStateStore } from '../telegram/telegram-state-store'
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

function makeTelegramBot(id: string, name: string): Bot {
  return BotSchema.parse({
    id,
    name,
    hostId: 'local',
    folder: name.toLowerCase(),
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: FIXED_NOW_MS,
    updatedAt: FIXED_NOW_MS
  })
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
    fillJournalConnectorReplies(
      db,
      [
        {
          account,
          deliveryId: 'd-filled',
          outcome: 'answered',
          answerDeliveryId: 'd-filled',
          prose: 'old answer'
        },
        {
          account: otherAccount,
          deliveryId: 'd-other',
          outcome: 'answered',
          answerDeliveryId: 'd-other',
          prose: 'other answer'
        }
      ],
      FIXED_NOW_MS
    )

    expect(discardJournalConnectorReplies(db, account)).toBe(2)
    expect(readJournalConnectorReplies(db).map((r) => r.deliveryId)).toEqual(['d-other'])

    // Verify dropStaleBindingReplies drops old bindingId rows while keeping current and untagged rows.
    recordDelivery(db, 's3', account, 'd-stale', conv, 'inst-old')
    recordDelivery(db, 's3', account, 'd-current', conv, 'inst-new')
    recordDelivery(db, 's3', account, 'd-legacy', conv)
    fillJournalConnectorReplies(
      db,
      ['d-stale', 'd-current', 'd-legacy'].map((deliveryId) => ({
        account,
        deliveryId,
        outcome: 'answered' as const,
        answerDeliveryId: deliveryId,
        prose: deliveryId
      })),
      FIXED_NOW_MS
    )
    const owed = await journal.readOwed(account, null, 10)
    const kept = await dropStaleBindingReplies(journal, owed, 'inst-new')
    expect(kept.map((r) => r.deliveryId)).toEqual(['d-current', 'd-legacy'])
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
    const cancels: unknown[] = []
    const started: {
      externalId: string
      deliveryId: string
      account: string
      bindingId?: string
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real-wiring seam stub recording deliveries into SQLite.
    const seam = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (
        _h: unknown,
        key: { source: 'lark'; externalId: string },
        deliveryId: string,
        input: { reply?: { account: string; bindingId?: string } }
      ) => {
        const account = input.reply!.account
        const bindingId = input.reply!.bindingId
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

    const service1 = makeService()
    const cred1 = await service1.credentialStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_alpha',
      region: 'lark',
      botId: 'bot-atlas',
      ownerOpenId: LARK_OWNER_ID,
      botOpenId: LARK_BOT_OPEN_ID,
      botName: 'Atlas'
    })
    await service1.start()
    await server.waitForClient(LARK_APP_ID)

    // 1) Normal turn with no disconnect delivers its answer.
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: LARK_OWNER_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_normal_1',
        chat_id: LARK_DM_CHAT_ID,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'normal turn' })
      }
    })
    await vi.waitFor(() => expect(started).toHaveLength(1))
    expect(started[0]!.bindingId).toBe(cred1.installationId)
    fillJournalConnectorReplies(
      db,
      [
        {
          account: started[0]!.account,
          deliveryId: 'om_normal_1',
          outcome: 'answered',
          answerDeliveryId: 'om_normal_1',
          prose: 'NORMAL LARK ANSWER'
        }
      ],
      FIXED_NOW_MS
    )
    service1.repliesFilled()
    await vi.waitFor(() =>
      expect(server.ops.some((op) => JSON.stringify(op).includes('NORMAL LARK ANSWER'))).toBe(true)
    )

    // 2) Start a turn, explicitly disconnect mid-turn.
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: LARK_OWNER_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_midturn_1',
        chat_id: LARK_DM_CHAT_ID,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'midturn question' })
      }
    })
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
    expect(
      fillJournalConnectorReplies(
        db,
        [
          {
            account: midturn.account,
            deliveryId: 'om_midturn_1',
            outcome: 'answered',
            answerDeliveryId: 'om_midturn_1',
            prose: 'STALE ANSWER ONE'
          }
        ],
        FIXED_NOW_MS
      )
    ).toBe(0)
    const dmExternalId = larkConversationExternalId(LARK_APP_ID, LARK_DM_CHAT_ID)
    recordDelivery(
      db,
      'sess-late',
      midturn.account,
      'om_late_race',
      { source: 'lark', externalId: dmExternalId },
      midturn.bindingId
    )
    fillJournalConnectorReplies(
      db,
      [
        {
          account: midturn.account,
          deliveryId: 'om_late_race',
          outcome: 'answered',
          answerDeliveryId: 'om_late_race',
          prose: 'STALE LATE RACE ANSWER'
        }
      ],
      FIXED_NOW_MS
    )

    // 4) Reconnect same app to the SAME bot -> fresh installationId, nothing old is posted.
    const cred2 = await service1.credentialStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_alpha',
      region: 'lark',
      botId: 'bot-atlas',
      ownerOpenId: LARK_OWNER_ID,
      botOpenId: LARK_BOT_OPEN_ID,
      botName: 'Atlas'
    })
    expect(cred2.installationId).not.toBe(cred1.installationId)
    await service1.connectApp(cred2)
    await server.waitForClient(LARK_APP_ID)
    await service1.bridge.drainReplies(LARK_APP_ID)
    expect(JSON.stringify(server.ops)).not.toContain('STALE ANSWER ONE')
    expect(JSON.stringify(server.ops)).not.toContain('STALE LATE RACE ANSWER')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)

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
    fillJournalConnectorReplies(
      db,
      [
        {
          account: larkReplyAccount(LARK_APP_ID),
          deliveryId: 'om_late_race_2',
          outcome: 'answered',
          answerDeliveryId: 'om_late_race_2',
          prose: 'STALE DIFFERENT BOT ANSWER'
        }
      ],
      FIXED_NOW_MS
    )
    const cred3 = await service1.credentialStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_alpha',
      region: 'lark',
      botId: 'bot-nova',
      ownerOpenId: LARK_OWNER_ID,
      botOpenId: LARK_BOT_OPEN_ID,
      botName: 'Nova'
    })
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
    fillJournalConnectorReplies(
      db,
      [
        {
          account: larkReplyAccount(LARK_APP_ID),
          deliveryId: 'om_late_restart',
          outcome: 'answered',
          answerDeliveryId: 'om_late_restart',
          prose: 'STALE ACROSS RESTART'
        },
        {
          account: larkReplyAccount(LARK_APP_ID),
          deliveryId: 'om_keep_restart',
          outcome: 'answered',
          answerDeliveryId: 'om_keep_restart',
          prose: 'CURRENT ACROSS RESTART'
        }
      ],
      FIXED_NOW_MS
    )

    service1.stop()
    const service2 = makeService()
    await service2.start()
    await server.waitForClient(LARK_APP_ID)
    await vi.waitFor(() =>
      expect(server.ops.some((op) => JSON.stringify(op).includes('CURRENT ACROSS RESTART'))).toBe(
        true
      )
    )
    expect(JSON.stringify(server.ops)).not.toContain('STALE ACROSS RESTART')

    // 7) forgetBot also discards pending replies.
    recordDelivery(
      db,
      'sess-forget',
      larkReplyAccount(LARK_APP_ID),
      'om_forget_1',
      { source: 'lark', externalId: dmExternalId },
      cred3.installationId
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
        key: { source: 'telegram'; externalId: string },
        deliveryId: string,
        input: { reply?: { account: string; bindingId?: string } }
      ) => {
        const account = input.reply!.account
        const bindingId = input.reply!.bindingId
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

    const bots = [makeTelegramBot('bot-atlas', 'Atlas'), makeTelegramBot('bot-nova', 'Nova')]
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
    fake.pushUpdate(TG_TOKEN, {
      update_id: 1,
      message: {
        message_id: 101,
        date: FIXED_NOW_SEC,
        chat: { id: TG_OWNER_ID, type: 'private' },
        from: { id: TG_OWNER_ID, is_bot: false, first_name: 'Owner' },
        text: 'normal telegram turn'
      }
    })
    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 3000 })
    expect(started[0]!.bindingId).toBe(install1)
    fillJournalConnectorReplies(
      db,
      [
        {
          account: started[0]!.account,
          deliveryId: started[0]!.deliveryId,
          outcome: 'answered',
          answerDeliveryId: started[0]!.deliveryId,
          prose: 'NORMAL TELEGRAM ANSWER'
        }
      ],
      FIXED_NOW_MS
    )
    host1.repliesFilled()
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'sendMessage' && String(c.body.text).includes('NORMAL TELEGRAM ANSWER')
        )
      ).toBe(true)
    )

    // 2) Start a turn, detach mid-turn.
    fake.pushUpdate(TG_TOKEN, {
      update_id: 2,
      message: {
        message_id: 102,
        date: FIXED_NOW_SEC,
        chat: { id: TG_OWNER_ID, type: 'private' },
        from: { id: TG_OWNER_ID, is_bot: false, first_name: 'Owner' },
        text: 'midturn telegram question'
      }
    })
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
    expect(
      fillJournalConnectorReplies(
        db,
        [
          {
            account: midturn.account,
            deliveryId: midturn.deliveryId,
            outcome: 'answered',
            answerDeliveryId: midturn.deliveryId,
            prose: 'STALE TG ANSWER'
          }
        ],
        FIXED_NOW_MS
      )
    ).toBe(0)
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
    fillJournalConnectorReplies(
      db,
      [
        {
          account: midturn.account,
          deliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:199`,
          outcome: 'answered',
          answerDeliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:199`,
          prose: 'STALE TG LATE RACE'
        }
      ],
      FIXED_NOW_MS
    )

    // 4) Reconnect same bot -> fresh installationId, nothing old is posted.
    await host1.attachBot(baseCred('bot-atlas'))
    const install2 = host1.getCredential(TG_BOT_ID)?.installationId
    expect(install2).toBeTruthy()
    expect(install2).not.toBe(install1)
    await host1.bridge.drainReplies(TG_BOT_ID)
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG ANSWER')
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG LATE RACE')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)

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
    fillJournalConnectorReplies(
      db,
      [
        {
          account: telegramReplyAccount(TG_BOT_ID),
          deliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:200`,
          outcome: 'answered',
          answerDeliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:200`,
          prose: 'STALE TG DIFFERENT BOT'
        }
      ],
      FIXED_NOW_MS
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
    fillJournalConnectorReplies(
      db,
      [
        {
          account: telegramReplyAccount(TG_BOT_ID),
          deliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:201`,
          outcome: 'answered',
          answerDeliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:201`,
          prose: 'STALE TG ACROSS RESTART'
        },
        {
          account: telegramReplyAccount(TG_BOT_ID),
          deliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:202`,
          outcome: 'answered',
          answerDeliveryId: `tg:${TG_BOT_ID}:${TG_OWNER_ID}:202`,
          prose: 'CURRENT TG ACROSS RESTART'
        }
      ],
      FIXED_NOW_MS
    )

    host1.stop()
    const host2 = makeHost()
    await host2.start()
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'sendMessage' && String(c.body.text).includes('CURRENT TG ACROSS RESTART')
        )
      ).toBe(true)
    )
    expect(JSON.stringify(fake.recordedCalls)).not.toContain('STALE TG ACROSS RESTART')

    // 7) forgetBot also discards pending replies (both active and stored-only).
    recordDelivery(
      db,
      'sess-tg-forget',
      telegramReplyAccount(TG_BOT_ID),
      `tg:${TG_BOT_ID}:${TG_OWNER_ID}:203`,
      { source: 'telegram', externalId: dmExternalId },
      install3
    )
    await host2.forgetBot('bot-nova')
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
  })
})
