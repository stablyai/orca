// Full offline fake-server E2E suite for the Telegram connector (zero real Telegram calls).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { BOT_TELEGRAM_LINK_LIMIT } from '../../shared/connector-bot-telegram-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramCredentialStore } from './telegram-credential-store'
import { buildTelegramDiagnosticsBundle } from './telegram-diagnostics'
import { TelegramHostService } from './telegram-host-service'
import { createTelegramPairingClient } from './telegram-pairing-client'
import {
  cancelTelegramPairing,
  clearActiveTelegramPairings,
  disconnectTelegramBot,
  pollTelegramPairing,
  startTelegramPairing
} from './telegram-setup-service'
import { TelegramStateStore } from './telegram-state-store'

const FIXED_NOW_MS = 1_700_000_000_000
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1000)
const FIXED_ISO = '2026-12-09T00:00:00.000Z'
const fakeToken = (id: string, tag: string) => [id, `TEST_ONLY_${tag}_${'x'.repeat(22)}`].join(':')

function makeFakeCloud(baseUrl: string) {
  return {
    call: async <TSchema extends z.ZodType>(
      path: string,
      body: unknown,
      schema: TSchema,
      opts?: { method?: 'GET' | 'POST' }
    ) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: opts?.method ?? 'POST',
        ...(body !== undefined
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {})
      })
      if (!res.ok) {
        return {
          ok: false as const,
          status: res.status,
          error: `http_${res.status}`,
          retryAfterMs: null
        }
      }
      const parsed = schema.safeParse(JSON.parse((await res.text()) || 'null'))
      return parsed.success
        ? { ok: true as const, value: parsed.data }
        : { ok: false as const, status: res.status, error: 'invalid_response', retryAfterMs: null }
    }
  }
}

function makeBot(id: string, name: string, members: Bot['members'] = []): Bot {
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
    members,
    slack: null,
    linear: null,
    github: null,
    createdAt: FIXED_NOW_MS,
    updatedAt: FIXED_NOW_MS
  })
}

describe('Telegram connector offline E2E', () => {
  let dir = ''
  let fake: FakeTelegramServer
  let host: TelegramHostService
  let bots: Bot[]
  let seamListener: ((e: ConversationEvent) => void) | null = null
  let failStartsLeft = 0
  let seamStarts: { externalId: string; prompt: string; asker: string }[] = []
  let seamSends: { externalId: string; text: string }[] = []
  let seamAnswers: { externalId: string; promptId: string; optionId: string }[] = []
  let owedReplies: {
    account: string
    deliveryId: string
    answerDeliveryId: string
    externalId: string
    prose: string
  }[] = []

  const SCOUT_TOKEN = fakeToken('800101', 'scout')
  const PIP_TOKEN = fakeToken('800202', 'pip')

  beforeEach(async () => {
    clearActiveTelegramPairings()
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-e2e-'))
    fake = new FakeTelegramServer()
    seamListener = null
    seamStarts = []
    failStartsLeft = 0
    seamSends = []
    seamAnswers = []
    owedReplies = []
    bots = [makeBot('bot-scout', 'Scout'), makeBot('bot-pip', 'Pip')]
    await fake.start()

    // Realistic seam stub: linkedChat returns null until started, and send throws external_conversation_not_found.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline E2E seam stub matching real seam contract
    const seamStub = {
      receipts: { known: () => false },
      watch: (_h: unknown, listener: (e: ConversationEvent) => void) => {
        seamListener = listener
        return () => {
          seamListener = null
        }
      },
      linkedChat: (key: { externalId: string }) =>
        seamStarts.some((s) => s.externalId === key.externalId)
          ? { sessionId: 's-1', worktreeId: 'ws-bot-scout' }
          : null,
      start: vi.fn(
        async (
          _h: unknown,
          key: { source: 'telegram'; externalId: string },
          _d: string,
          opts: { prompt: string; asker: { userId: string } }
        ) => {
          if (failStartsLeft > 0) {
            failStartsLeft -= 1
            throw new Error('seam_busy')
          }
          seamStarts.push({
            externalId: key.externalId,
            prompt: opts.prompt,
            asker: opts.asker.userId
          })
          return { conversation: key, initial: { outcome: 'accepted' as const } }
        }
      ),
      send: vi.fn(
        async (_h: unknown, key: { externalId: string }, _d: string, opts: { text: string }) => {
          if (!seamStarts.some((s) => s.externalId === key.externalId)) {
            throw new Error('external_conversation_not_found')
          }
          seamSends.push({ externalId: key.externalId, text: opts.text })
          return { outcome: 'accepted' as const }
        }
      ),
      answer: vi.fn(
        async (_h: unknown, key: { externalId: string }, promptId: string, optionId: string) => {
          seamAnswers.push({ externalId: key.externalId, promptId, optionId })
          return { outcome: 'accepted' as const }
        }
      ),
      cancel: vi.fn(async () => ({ outcome: 'accepted' as const }))
    } as unknown as ExternalConversationSeam

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: offline E2E reply journal stub
    const journalStub = {
      read: vi.fn(async () => []),
      fillOutcomes: vi.fn(async () => false),
      readOwed: vi.fn(async (account: string) =>
        owedReplies
          .filter((r) => r.account === account)
          .map((r) => ({
            account: r.account,
            deliveryId: r.deliveryId,
            conversation: { source: 'telegram' as const, externalId: r.externalId },
            sessionId: 's-1',
            epoch: 'e-1',
            messageId: 'm-1',
            queued: false,
            fill: {
              answerDeliveryId: r.answerDeliveryId,
              outcome: 'answered' as const,
              prose: r.prose,
              filledAt: FIXED_NOW_MS
            }
          }))
      ),
      sent: vi.fn(async (rows: { deliveryId: string }[]) => {
        const ids = new Set(rows.map((r) => r.deliveryId))
        owedReplies = owedReplies.filter((r) => !ids.has(r.deliveryId))
      })
    } as unknown as ConnectorReplyJournal

    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => seamStub,
      host: () => ({}),
      replyJournal: () => journalStub,
      credentialStore: new TelegramCredentialStore(join(dir, 'bots.enc')),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      now: () => FIXED_NOW_MS
    })
    await host.start()
  })

  afterEach(async () => {
    host.stop()
    await host.poller.stopAll()
    await host.stateStore.flush().catch(() => undefined)
    await fake.close()
    await rm(dir, { recursive: true, force: true })
  })

  const updateBot = async (id: string, updater: (saved: Bot) => Partial<Bot>) => {
    bots = bots.map((b) => (b.id === id ? { ...b, ...updater(b) } : b))
  }

  async function attachScoutAndPip() {
    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    fake.registerBot(PIP_TOKEN, {
      id: 800202,
      is_bot: true,
      first_name: 'Pip',
      username: 'pip_b9e12d34ab_bot',
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    await host.attachBot({
      telegramBotId: '800101',
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_a8f29c10fe_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: true,
      updatedAt: FIXED_ISO
    })
    await host.attachBot({
      telegramBotId: '800202',
      botToken: PIP_TOKEN,
      botUsername: 'pip_b9e12d34ab_bot',
      botName: 'Pip',
      botId: 'bot-pip',
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: true,
      updatedAt: FIXED_ISO
    })
  }

  it('completes one-tap pairing with 10-hex tag, enforces burn-on-read, and handles expiry', async () => {
    const cloud = makeFakeCloud(fake.baseUrl)
    const pairingClient = createTelegramPairingClient({ cloud: () => cloud })
    const started = await startTelegramPairing(
      pairingClient,
      { id: 'bot-scout', name: 'Scout' },
      undefined,
      FIXED_NOW_MS
    )
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    expect(started.value.pairingId).toMatch(/^[a-f0-9]{10}$/)
    fake.registerBot(SCOUT_TOKEN, {
      id: 800101,
      is_bot: true,
      first_name: 'Scout',
      username: started.value.suggestedUsername,
      can_join_groups: true,
      can_read_all_group_messages: true,
      supports_inline_queries: false
    })
    fake.completePairing(started.value.pairingId, {
      token: SCOUT_TOKEN,
      botUsername: started.value.suggestedUsername,
      ownerUserId: '5001',
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin'
    })
    const connected = await pollTelegramPairing({
      pairingClient,
      host,
      updateBot,
      pairingId: started.value.pairingId,
      apiBaseUrl: fake.baseUrl,
      now: FIXED_NOW_MS
    })
    expect(connected.status).toBe('connected')

    // Burn-on-read: second cloud poll returns expired.
    expect(await pairingClient.pollPairing(started.value.pairingId)).toEqual({
      ok: true,
      value: { status: 'expired' }
    })

    // Pairing expiry path.
    const exp = await startTelegramPairing(
      pairingClient,
      { id: 'bot-pip', name: 'Pip' },
      undefined,
      FIXED_NOW_MS
    )
    expect(exp.ok).toBe(true)
    if (exp.ok) {
      fake.expirePairing(exp.value.pairingId)
      const polled = await pollTelegramPairing({
        pairingClient,
        host,
        updateBot,
        pairingId: exp.value.pairingId,
        apiBaseUrl: fake.baseUrl,
        now: FIXED_NOW_MS
      })
      expect(polled.status).toBe('expired')
    }
  })

  it('retries an update whose handling failed instead of ignoring it as already seen', async () => {
    await attachScoutAndPip()
    failStartsLeft = 1
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 10,
        date: FIXED_NOW_SEC,
        chat: { id: 5001, type: 'private' },
        from: { id: 5001, is_bot: false, first_name: 'Maya', username: 'mayalin' },
        text: 'Summarize status'
      }
    })
    await vi.waitFor(() => expect(seamStarts).toHaveLength(1), { timeout: 5000 })
    expect(failStartsLeft).toBe(0)
  })

  it('guards >20 MB and failed inbound media, delivers tables & reply.md, redacts diagnostics, and disconnects', async () => {
    await attachScoutAndPip()

    // Owner DM with >20 MB document skips with oversized notice; missing getFile uses error notice.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 10,
        date: FIXED_NOW_SEC,
        chat: { id: 5001, type: 'private' },
        from: {
          id: 5001,
          is_bot: false,
          first_name: 'Maya',
          last_name: 'Lin',
          username: 'mayalin'
        },
        text: 'Summarize status',
        document: {
          file_id: 'big-file',
          file_unique_id: 'u-big',
          file_name: 'dump.bin',
          file_size: 25 * 1024 * 1024
        }
      }
    })
    await vi.waitFor(() => {
      expect(seamStarts).toHaveLength(1)
    })
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          String(c.body.text).includes('Skipped dump.bin (over the 20 MB limit).')
      )
    ).toBe(true)

    // Non-oversized getFile error reports media inspection error (not >20 MB).
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 2,
      message: {
        message_id: 11,
        date: FIXED_NOW_SEC + 1,
        chat: { id: 5001, type: 'private' },
        from: { id: 5001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        text: 'Check missing file',
        document: { file_id: 'missing-id', file_unique_id: 'u-miss', file_name: 'missing.txt' }
      }
    })
    await vi.waitFor(() => {
      expect(seamSends).toHaveLength(1)
    })
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          String(c.body.text).includes(
            'Could not download missing.txt; please resend it or paste its text.'
          )
      )
    ).toBe(true)

    // Deliver Markdown table + >12 KB reply.md through outbox.
    owedReplies.push(
      {
        account: 'telegram:800101',
        deliveryId: 'd-table',
        answerDeliveryId: 'a-table',
        externalId: seamStarts[0]!.externalId,
        prose: '| Service | Status |\n| --- | --- |\n| API | Healthy |'
      },
      {
        account: 'telegram:800101',
        deliveryId: 'd-long',
        answerDeliveryId: 'a-long',
        externalId: seamStarts[0]!.externalId,
        prose: 'Long deploy log line.\n\n'.repeat(700)
      }
    )
    host.repliesFilled()
    await vi.waitFor(() => {
      expect(owedReplies).toHaveLength(0)
    })
    expect(
      fake.recordedCalls.some(
        (c) =>
          c.method === 'sendRichMessage' &&
          JSON.stringify(c.body.rich_message).includes('"type":"table"') &&
          JSON.stringify(c.body.rich_message).includes('Healthy')
      )
    ).toBe(true)
    expect(fake.recordedCalls.some((c) => c.method === 'sendDocument')).toBe(true)

    // Diagnostics never leak token or any username.
    const diagJson = JSON.stringify(
      buildTelegramDiagnosticsBundle({
        telegramBotId: '800101',
        credential: host.getCredential('800101'),
        poller: host.getPollerDiagnostics('800101'),
        now: new Date(FIXED_NOW_MS)
      })
    )
    expect(diagJson).not.toContain(SCOUT_TOKEN)
    expect(diagJson).not.toContain('mayalin')
    expect(diagJson).not.toContain('scout_a8f29c10fe_bot')

    // Disconnect stops poller & clears credentials and state.
    await disconnectTelegramBot(host, updateBot, 'bot-scout', '800101')
    expect(host.listBotStatuses().some((b) => b.telegramBotId === '800101')).toBe(false)
    expect(await host.credentialStore.getBot('800101')).toBeNull()
  })

  it('enforces Who can ask, forum topic routing, and member inline approvals', async () => {
    bots[0] = makeBot('bot-scout', 'Scout', [
      { id: '5002', name: 'Sam Rivera', source: 'telegram', workspaceId: '800101' }
    ])
    await attachScoutAndPip()

    // Unauthorized user DM gets 1/hr notice and never reaches seam.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 1,
      message: {
        message_id: 20,
        date: FIXED_NOW_SEC,
        chat: { id: 6009, type: 'private' },
        from: { id: 6009, is_bot: false, first_name: 'Stranger' },
        text: 'Run deploy'
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessage' && Number(c.body.chat_id) === 6009
        )
      ).toBe(true)
    })
    expect(seamStarts).toHaveLength(0)

    // Forum topic mention with root-anchor reply routes cleanly.
    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 2,
      message: {
        message_id: 30,
        message_thread_id: 99,
        is_topic_message: true,
        date: FIXED_NOW_SEC,
        chat: { id: -1001234, type: 'supergroup', is_forum: true, title: 'Eng Forum' },
        from: {
          id: 5001,
          is_bot: false,
          first_name: 'Maya',
          last_name: 'Lin',
          username: 'mayalin'
        },
        reply_to_message: {
          message_id: 99,
          date: FIXED_NOW_SEC,
          chat: { id: -1001234, type: 'supergroup', is_forum: true }
        },
        text: '@scout_a8f29c10fe_bot check CI'
      }
    })
    await vi.waitFor(() => {
      expect(seamStarts.some((s) => s.externalId === 'telegram:800101:-1001234:topic:99')).toBe(
        true
      )
    })

    // Inline approval prompt: stranger click rejected with show_alert; invited member click resolves.
    seamListener?.({
      kind: 'prompt',
      worktreeId: 'ws-bot-scout',
      paneKey: 'pane-1',
      conversation: { source: 'telegram', externalId: 'telegram:800101:-1001234:topic:99' },
      prompt: {
        kind: 'approval',
        promptId: 'pr-1',
        tool: 'bash',
        summary: 'Run tests',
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
            Boolean(c.body.reply_markup) &&
            String(c.body.text).includes('Run tests')
        )
      ).toBe(true)
    })
    const promptCall = fake.recordedCalls.find(
      (c) =>
        c.method === 'sendMessage' &&
        Boolean(c.body.reply_markup) &&
        String(c.body.text).includes('Run tests')
    )!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake server recorded JSON body shape
    const markup = promptCall.body.reply_markup as {
      inline_keyboard: { callback_data: string }[][]
    }
    const approveData = markup.inline_keyboard[0]![0]!.callback_data

    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 3,
      callback_query: {
        id: 'cb-unauth',
        from: { id: 6009, is_bot: false, first_name: 'Stranger' },
        data: approveData
      }
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'answerCallbackQuery' &&
            c.body.callback_query_id === 'cb-unauth' &&
            c.body.text === 'Only the owner or invited people can answer this.' &&
            c.body.show_alert === true
        )
      ).toBe(true)
    })
    expect(seamAnswers).toHaveLength(0)

    fake.pushUpdate(SCOUT_TOKEN, {
      update_id: 4,
      callback_query: {
        id: 'cb-member',
        from: { id: 5002, is_bot: false, first_name: 'Sam', last_name: 'Rivera' },
        data: approveData
      }
    })
    await vi.waitFor(() => {
      expect(seamAnswers).toHaveLength(1)
    })
    expect(seamAnswers[0]).toEqual({
      externalId: 'telegram:800101:-1001234:topic:99',
      promptId: 'pr-1',
      optionId: 'allow'
    })
    await vi.waitFor(() => {
      expect(
        fake.recordedCalls.some(
          (c) =>
            c.method === 'editMessageText' &&
            String(c.body.text ?? '').includes('✓ Approve by Sam Rivera')
        )
      ).toBe(true)
    })
  })

  it('halts polling on 409 conflict and cleans up credentials and state on bot delete', async () => {
    await attachScoutAndPip()
    fake.injectNextError(PIP_TOKEN, 'getUpdates', {
      status: 409,
      errorCode: 409,
      description: 'Conflict: terminated by other getUpdates request'
    })
    await vi.waitFor(() => {
      expect(host.getPollerDiagnostics('800202')?.pollState).toBe('conflict')
    })

    await host.forgetBot('bot-scout')
    await host.forgetBot('bot-pip')
    expect(host.listBotStatuses()).toEqual([])
    expect(await host.credentialStore.listBots()).toEqual([])
  })

  describe('Reconnect', () => {
    const OLD = '800101'
    const OTHER = '800505'
    const NEW = '800303'
    const NEW_TOKEN = fakeToken(NEW, 'scout_new')
    const link = (telegramBotId: string) => ({
      telegramBotId,
      botUsername: `scout_${telegramBotId}_bot`,
      ownerTelegramUserId: '5001'
    })
    const cred = (telegramBotId: string) => ({
      telegramBotId,
      botToken: fakeToken(telegramBotId, 'cred'),
      botUsername: `scout_${telegramBotId}_bot`,
      botId: 'bot-scout',
      ownerUserId: '5001',
      updatedAt: FIXED_ISO
    })
    let updateId = 100
    const canAsk = async (telegramBotId: string, userId: number) => {
      updateId += 1
      const routed = await host.router.routeUpdate(cred(telegramBotId), {
        update_id: updateId,
        message: {
          message_id: updateId,
          date: FIXED_NOW_SEC,
          chat: { id: userId, type: 'private' },
          from: { id: userId, is_bot: false, first_name: `Person ${userId}` },
          text: 'status?'
        }
      })
      return routed.kind === 'message'
    }
    const scout = () => bots.find((b) => b.id === 'bot-scout')!

    beforeEach(() => {
      bots = [
        {
          ...makeBot('bot-scout', 'Scout', [
            { id: '6001', name: 'Daniel Cho', source: 'telegram', workspaceId: OLD },
            { id: '6002', name: 'Priya Nair', source: 'telegram', workspaceId: OLD },
            { id: '6003', name: 'Lee Park', source: 'telegram' }
          ]),
          telegramBots: [link(OLD), link(OTHER)]
        }
      ]
    })

    async function startReconnect(save: typeof updateBot = updateBot) {
      const pairingClient = createTelegramPairingClient({
        cloud: () => makeFakeCloud(fake.baseUrl)
      })
      const started = await startTelegramPairing(pairingClient, scout(), OLD, FIXED_NOW_MS)
      if (!started.ok) {
        throw new Error(started.error)
      }
      const poll = () =>
        pollTelegramPairing({
          pairingClient,
          host,
          updateBot: save,
          pairingId: started.value.pairingId,
          apiBaseUrl: fake.baseUrl,
          now: FIXED_NOW_MS
        })
      return { pairingId: started.value.pairingId, poll }
    }

    it('moves only the replaced link’s people to the new bot, once it pairs', async () => {
      const { pairingId, poll } = await startReconnect()
      // Until the new bot pairs, the old link and its people stand, and only there.
      expect(await canAsk(OLD, 6001)).toBe(true)
      expect(await canAsk(OTHER, 6001)).toBe(false)

      // The owner removes Priya while Reconnect waits.
      await updateBot('bot-scout', (saved) => ({
        members: saved.members.filter((m) => m.id !== '6002')
      }))
      const username = fake.getPairing(pairingId)!.suggestedUsername
      fake.registerBot(NEW_TOKEN, {
        id: Number(NEW),
        is_bot: true,
        first_name: 'Scout',
        username,
        can_join_groups: true,
        can_read_all_group_messages: true,
        supports_inline_queries: false
      })
      fake.completePairing(pairingId, {
        token: NEW_TOKEN,
        botUsername: username,
        ownerUserId: '5001',
        ownerName: 'Maya Lin'
      })
      expect((await poll()).status).toBe('connected')

      expect(scout().telegramBots?.map((b) => b.telegramBotId)).toEqual([OTHER, NEW])
      expect(scout().members.map((m) => [m.id, m.workspaceId])).toEqual([
        ['6001', NEW],
        ['6003', undefined]
      ])
      expect(await canAsk(NEW, 6001)).toBe(true)
      expect(await canAsk(OTHER, 6001)).toBe(false)
      expect(await canAsk(NEW, 6002)).toBe(false)
      // A grant with no link id applies to no Telegram bot.
      expect(await canAsk(OTHER, 6003)).toBe(false)
      expect(host.getCredential(OLD)).toBeNull()
    })

    function handOver(pairingId: string, register: boolean) {
      const username = fake.getPairing(pairingId)!.suggestedUsername
      if (register) {
        fake.registerBot(NEW_TOKEN, {
          id: Number(NEW),
          is_bot: true,
          first_name: 'Scout',
          username,
          can_join_groups: true,
          can_read_all_group_messages: true,
          supports_inline_queries: false
        })
      }
      fake.completePairing(pairingId, {
        token: NEW_TOKEN,
        botUsername: username,
        ownerUserId: '5001',
        ownerName: 'Maya Lin'
      })
    }

    it('leaves the old link and its people as they were when Telegram rejects the new token', async () => {
      const before = structuredClone(scout())
      const { pairingId, poll } = await startReconnect()
      handOver(pairingId, false)
      expect(await poll()).toEqual({ status: 'error', error: 'unauthorized' })
      expect(scout()).toEqual(before)
      expect(host.getCredential(NEW)).toBeNull()
      expect(await canAsk(OLD, 6001)).toBe(true)
    })

    it('takes the new credential back when the record cannot be saved, so no link is half made', async () => {
      const before = structuredClone(scout())
      const failingSave = async () => {
        throw new Error('disk full')
      }
      const { pairingId, poll } = await startReconnect(failingSave)
      handOver(pairingId, true)
      await expect(poll()).rejects.toThrow('disk full')
      expect(scout()).toEqual(before)
      expect(host.getCredential(NEW)).toBeNull()
      expect(await host.credentialStore.listBots()).toEqual([])
      expect(await canAsk(OLD, 6001)).toBe(true)
    })

    it('leaves the record as it was when the new credential cannot be saved', async () => {
      const before = structuredClone(scout())
      vi.spyOn(host.credentialStore, 'saveBot').mockRejectedValueOnce(new Error('disk full'))
      const { pairingId, poll } = await startReconnect()
      handOver(pairingId, true)
      await expect(poll()).rejects.toThrow('disk full')
      expect(scout()).toEqual(before)
      expect(await canAsk(OLD, 6001)).toBe(true)
    })

    it('leaves the old link and its people as they were when the pairing is cancelled', async () => {
      const before = structuredClone(scout())
      const { pairingId } = await startReconnect()
      cancelTelegramPairing(pairingId)
      expect(scout()).toEqual(before)
      expect(await canAsk(OLD, 6001)).toBe(true)
      expect(await canAsk(OTHER, 6001)).toBe(false)
    })

    it('refuses a ninth Telegram bot but lets one of eight be replaced', async () => {
      const ids = Array.from({ length: 8 }, (_, i) => String(800600 + i))
      bots = [{ ...scout(), telegramBots: ids.map(link) }]
      const pairingClient = createTelegramPairingClient({
        cloud: () => makeFakeCloud(fake.baseUrl)
      })
      expect(await startTelegramPairing(pairingClient, scout(), undefined, FIXED_NOW_MS)).toEqual({
        ok: false,
        error: BOT_TELEGRAM_LINK_LIMIT
      })
      expect((await startTelegramPairing(pairingClient, scout(), ids[0], FIXED_NOW_MS)).ok).toBe(
        true
      )
    })
  })
})
