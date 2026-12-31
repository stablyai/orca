// Real-wiring tests: connector.reply RPC -> sendLocalFiles -> TelegramBridge -> TelegramBotApiClient -> FakeTelegramServer.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConnectorReply } from '#shared/rpc-contract/connectors/connector-params'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  enqueueFilledJournalConnectorReply,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_METHODS } from '../runtime/rpc/methods/connectors/connector'
import { mapRuntimeError } from '../runtime/rpc/responses/rpc-response'
import Database from '../sqlite/sync-database'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { telegramConversationExternalId } from './telegram-addressing'
import { telegramChatActions } from './telegram-actions'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { TelegramStateStore } from './telegram-state-store'

const SESSION_ID = '99999999-9999-4999-8999-999999999999'
const TG_BOT_ID = '840101'
const FAKE_TOKEN = `${TG_BOT_ID}:TEST_ONLY_kestrel_${'k'.repeat(20)}`
const BOT = { id: 'bot-kestrel', name: 'Kestrel', folderWorkspaceId: 'folder-kestrel' }

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real connector.reply handler invoked through RPC schema + error mapper.
const replyHandler = CONNECTOR_METHODS.find((m) => m.name === 'connector.reply')!.handler as (
  params: unknown,
  context: unknown
) => Promise<unknown>

describe('Telegram outbound files (RPC -> shared owner -> Telegram Bot API)', () => {
  let dir: string
  let db: Database
  let server: FakeTelegramServer
  let stateStore: TelegramStateStore
  let bridge: TelegramBridge
  let journal: ConnectorReplyJournal
  let replySeq = 0

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-tg-outbound-files-'))
    db = new Database(join(dir, 'journal.db'))
    migrateJournalDomainSchema(db)
    journal = {
      read: async () => readJournalConnectorReplies(db),
      readOwed: async (account, after, limit) =>
        readOwedJournalConnectorReplies(db, account, after, limit),
      fillOutcomes: async () => false,
      enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
      sent: async (keys) => sentJournalConnectorReplies(db, keys, 1_800_000_000_000)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply reads only connectorReplies().
    setStructuredAgentSessionHost({ deps: { store: { connectorReplies: () => journal } } } as never)

    server = new FakeTelegramServer()
    await server.start()
    server.registerBot(FAKE_TOKEN, {
      id: Number(TG_BOT_ID),
      is_bot: true,
      first_name: 'Kestrel',
      username: 'kestrel_test_bot'
    })

    stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })
    bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bridge only needs replyJournal + client for drain/sendFiles.
      seam: () => null as unknown as ExternalConversationSeam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused host stub.
      host: () => ({}) as never,
      stateStore,
      getClient: (id) => (id === TG_BOT_ID ? client : null),
      listConnectedBotIds: () => [TG_BOT_ID],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal bot record for name footer.
      getBotForTelegramId: () => BOT as never,
      replyJournal: () => journal
    })
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    bridge.stopWatching()
    await stateStore.flush().catch(() => undefined)
    await server.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function makeRpc(
    externalId: string,
    options?: { telegramHost?: { bridge: TelegramBridge; repliesFilled: () => void } | null }
  ) {
    const runtime = {
      parts: {
        bots: {
          getExternalConversationSeam: () => ({
            replyTarget: () => ({
              key: { source: 'telegram' as const, externalId },
              turnId: 1,
              worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
              bot: { kind: 'bot', botId: BOT.id },
              place: 'the Telegram DM'
            })
          }),
          getConnectorCloud: () => null,
          telegramHost:
            options && 'telegramHost' in options
              ? options.telegramHost
              : { bridge, repliesFilled: () => void bridge.drainReplies(TG_BOT_ID) },
          records: { enabled: () => true, list: () => [BOT] }
        }
      }
    }
    return async (input: { text?: string; files: string[]; replyId?: string }) => {
      replySeq += 1
      const params = {
        sessionId: SESSION_ID,
        replyId: input.replyId ?? `tg-reply-${replySeq}`,
        ...(input.text ? { text: input.text } : {}),
        files: input.files.map((p) => ({ path: p, name: basename(p) }))
      }
      try {
        return {
          ok: true as const,
          result: await replyHandler(ConnectorReply.parse(params), { runtime })
        }
      } catch (error: unknown) {
        return {
          ok: false as const,
          error: mapRuntimeError('rep-tg', { runtimeId: 'rt-1' }, error).error
        }
      }
    }
  }

  describe('file captions', () => {
    const externalId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: -100123,
      kind: 'chain',
      rootMessageId: 12
    })
    const file = () => join(dir, 'one.zip')
    const sends = () =>
      server.recordedCalls.map(({ method, body }) => ({
        method,
        body:
          typeof body.caption === 'string'
            ? { ...body, caption: body.caption.replaceAll('\r\n', '\n') }
            : body
      }))
    const text = '@receiver_test_bot **read this**'
    const caption = '@receiver_test_bot <b>read this</b>\n\n<i>Kestrel</i>'

    beforeEach(() => writeFileSync(file(), 'fixture'))

    it('keeps the mention with the single file across concurrent and repeated replies', async () => {
      const reply = makeRpc(externalId)
      const args = { replyId: 'one-caption', text, files: [file()] }
      const results = await Promise.all([reply(args), reply(args)])
      expect(results.some((r) => r.ok)).toBe(true)
      await reply(args)
      await bridge.drainReplies()
      expect(sends()).toMatchObject([
        { method: 'sendDocument', body: { caption, parse_mode: 'HTML' } }
      ])
    })

    it('keeps the caption on a refused photo and a group move', async () => {
      const photo = join(dir, 'chart.png')
      writeFileSync(photo, PNG_BYTES)
      server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
        status: 400,
        errorCode: 400,
        description: 'Bad Request: PHOTO_INVALID_DIMENSIONS'
      })
      server.injectNextError(FAKE_TOKEN, 'sendDocument', {
        status: 400,
        errorCode: 400,
        description: 'Group moved',
        migrateToChatId: -100999
      })
      expect((await makeRpc(externalId)({ text, files: [photo] })).ok).toBe(true)
      expect(sends()).toMatchObject([
        { method: 'sendPhoto', body: { caption } },
        { method: 'sendDocument', body: { caption } },
        { method: 'sendDocument', body: { caption, chat_id: '-100999' } }
      ])
      expect(sends()[2]!.body).not.toHaveProperty('reply_parameters')
    })

    it('queues the words once after a definite refusal', async () => {
      server.injectNextError(FAKE_TOKEN, 'sendDocument', {
        status: 403,
        errorCode: 403,
        description: 'Forbidden'
      })
      expect(await makeRpc(externalId)({ text, files: [file()] })).toMatchObject({
        ok: false,
        error: { code: 'connector_refused' }
      })
      await bridge.drainReplies()
      expect(sends()).toMatchObject([
        { method: 'sendDocument', body: { caption } },
        { method: 'sendMessage', body: { text: caption } }
      ])
    })

    it('falls back to separate delivery when Telegram refuses the caption markup', async () => {
      server.injectNextError(FAKE_TOKEN, 'sendDocument', {
        status: 400,
        errorCode: 400,
        description: "Bad Request: can't parse entities"
      })
      expect((await makeRpc(externalId)({ text, files: [file()] })).ok).toBe(true)
      expect(sends()).toMatchObject([
        { method: 'sendDocument', body: { caption } },
        { method: 'sendMessage', body: { text: caption } },
        { method: 'sendDocument' }
      ])
      expect(sends()[2]!.body).not.toHaveProperty('caption')
    })

    it('sends the file separately and queues the words once when an earlier reply is rate-limited', async () => {
      await journal.enqueueFilled!({
        account: `telegram:${TG_BOT_ID}`,
        deliveryId: 'earlier',
        sessionId: SESSION_ID,
        conversation: { source: 'telegram', externalId },
        prose: 'Earlier',
        filledAt: 1
      })
      server.injectNextError(FAKE_TOKEN, 'sendMessage', {
        status: 429,
        errorCode: 429,
        description: 'Too many requests',
        retryAfterSec: 60
      })
      expect((await makeRpc(externalId)({ text, files: [file()] })).ok).toBe(true)
      expect(sends()).toMatchObject([
        { method: 'sendMessage', body: { text: 'Earlier\n\n<i>Kestrel</i>' } },
        { method: 'sendDocument' }
      ])
      expect(sends()[1]!.body).not.toHaveProperty('caption')
      const owed = await journal.readOwed(`telegram:${TG_BOT_ID}`, null, 3)
      expect(owed).toHaveLength(2)
      expect(owed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ fill: expect.objectContaining({ prose: 'Earlier' }) }),
          expect.objectContaining({ fill: expect.objectContaining({ prose: text }) })
        ])
      )
    })

    it('never resends either part after a lost response', async () => {
      server.injectNextError(FAKE_TOKEN, 'sendDocument', {
        status: 0,
        errorCode: 0,
        description: 'drop',
        drop: true
      })
      const reply = makeRpc(externalId)
      const args = { replyId: 'unknown-caption', text, files: [file()] }
      const result = await reply(args)
      expect(result).toMatchObject({ ok: false, error: { code: 'connector_post_unknown' } })
      if (!result.ok) {
        expect(result.error.message).toMatch(/one\.zip.*text.*may have been sent.*Check the chat/)
      }
      expect((await reply(args)).ok).toBe(false)
      await bridge.drainReplies()
      expect(sends()).toMatchObject([{ method: 'sendDocument', body: { caption } }])
    })

    it('retries a refused multi-file reply without repeating its words', async () => {
      const reply = makeRpc(externalId)
      const args = { replyId: 'separate-files', text, files: [file(), file()] }
      server.injectNextError(FAKE_TOKEN, 'sendDocument', {
        status: 403,
        errorCode: 403,
        description: 'Forbidden'
      })
      expect((await reply(args)).ok).toBe(false)
      expect((await reply(args)).ok).toBe(true)
      expect(sends().map(({ method }) => method)).toEqual([
        'sendMessage',
        'sendDocument',
        'sendDocument',
        'sendDocument'
      ])
    })

    it('sends older owed words first and keeps oversized and multi-file replies separate', async () => {
      const reply = makeRpc(externalId)
      await journal.enqueueFilled!({
        account: `telegram:${TG_BOT_ID}`,
        deliveryId: 'earlier',
        sessionId: SESSION_ID,
        conversation: { source: 'telegram', externalId },
        prose: 'Earlier',
        filledAt: 1
      })
      const limit = `**${'x'.repeat(1014)}&**`
      await reply({ text: limit, files: [file()] })
      await reply({ text: `${'x'.repeat(1014)}😀`, files: [file()] })
      await reply({ text, files: [file(), file()] })
      expect(sends()).toMatchObject([
        { method: 'sendMessage', body: { text: 'Earlier\n\n<i>Kestrel</i>' } },
        {
          method: 'sendDocument',
          body: { caption: `<b>${'x'.repeat(1014)}&amp;</b>\n\n<i>Kestrel</i>` }
        },
        { method: 'sendMessage' },
        { method: 'sendDocument' },
        { method: 'sendMessage', body: { text: caption } },
        { method: 'sendDocument' },
        { method: 'sendDocument' }
      ])
      for (const index of [3, 5, 6]) {
        expect(sends()[index]!.body).not.toHaveProperty('caption')
      }
    })
  })

  it('bounds the refusal reason to one short line without the bot token', async () => {
    const extId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 50010,
      kind: 'dm'
    })
    const docPath = join(dir, 'summary.pdf')
    writeFileSync(docPath, '%PDF-1.4 sample')
    server.injectNextError(FAKE_TOKEN, 'sendDocument', {
      status: 400,
      errorCode: 400,
      description: `Bad Request: no\r\n\nroute /bot${FAKE_TOKEN}/ ${'x'.repeat(5_000)}`
    })

    const res = await makeRpc(extId)({ files: [docPath] })
    expect(res).toMatchObject({
      ok: false,
      error: {
        code: 'connector_refused',
        message: `Telegram refused summary.pdf: 400 Bad Request: no route /bot[REDACTED]/ ${'x'.repeat(157)}… Nothing was posted.`
      }
    })
    expect(server.recordedCalls.map((c) => c.method)).toEqual(['sendDocument'])
  })

  it('returns unknown_outcome and NEVER retries on dropped connection or 5xx', async () => {
    const extId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 50010,
      kind: 'dm'
    })
    const imgPath = join(dir, 'chart.png')
    const docPath = join(dir, 'report.pdf')
    writeFileSync(imgPath, PNG_BYTES)
    writeFileSync(docPath, '%PDF-1.4 report')
    const call = makeRpc(extId)

    // Connection drop after upload starts on sendPhoto -> unknown_outcome, must NOT retry as photo or document.
    server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
      status: 0,
      errorCode: 0,
      description: 'drop',
      drop: true
    })
    const dropped = await call({ files: [imgPath] })
    expect(dropped.ok).toBe(false)
    if (!dropped.ok) {
      expect(dropped.error.code).toBe('connector_post_unknown')
      expect(dropped.error.message).toMatch(/may have been sent/)
    }
    expect(server.recordedCalls.map((c) => c.method)).toEqual(['sendPhoto'])

    // 500 on 2nd file -> unknown_outcome, no retry, names 1st posted file.
    const before = server.recordedCalls.length
    server.injectNextError(FAKE_TOKEN, 'sendDocument', {
      status: 500,
      errorCode: 500,
      description: 'Internal Server Error'
    })
    const serverErr = await call({ files: [imgPath, docPath] })
    expect(serverErr.ok).toBe(false)
    if (!serverErr.ok) {
      expect(serverErr.error.code).toBe('connector_post_unknown')
      expect(serverErr.error.message).toMatch(
        /may have been sent\. Check the chat before trying again\. Already posted: chart\.png\./
      )
    }
    expect(server.recordedCalls.slice(before).map((c) => c.method)).toEqual([
      'sendPhoto',
      'sendDocument'
    ])
  })

  describe('orca telegram attach', () => {
    const OWNER = '5001'
    const SAM = '6001'
    const GROUP = -1009001
    const png = () => join(dir, 'chart.png')
    const note = () => join(dir, 'garden-note.txt')
    const sends = () => server.recordedCalls.filter(({ method }) => method.startsWith('send'))

    beforeEach(async () => {
      writeFileSync(png(), PNG_BYTES)
      writeFileSync(note(), 'Seedlings potted: 24')
      const seen = { userId: SAM, name: 'Sam', username: 'sam', seenInDm: true }
      await stateStore.recordPerson(TG_BOT_ID, seen)
      await stateStore.recordPerson(TG_BOT_ID, { ...seen, userId: '9009', username: 'stranger' })
      await stateStore.recordGroupChat(TG_BOT_ID, GROUP)
    })

    const attach = async (
      ref: string,
      args: { filePath: string; text?: string },
      wakingChat?: string,
      stopWith?: 'cancel' | 'disconnect'
    ) => {
      const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: server.baseUrl })
      const cancel = new AbortController()
      let connected = true
      if (stopWith) {
        // Telegram answers the first upload, then the run stops before Orca reads on.
        const sendPhoto = client.sendPhoto.bind(client)
        client.sendPhoto = (params) =>
          sendPhoto(params).finally(() => {
            connected = stopWith !== 'disconnect'
            if (stopWith === 'cancel') {
              cancel.abort()
            }
          })
      }
      const telegramHost = {
        getClient: () => (connected ? client : null),
        getCredential: () => ({ botId: BOT.id, ownerUserId: OWNER, ownerName: 'Maya' }),
        toStatus: () => null,
        stateStore,
        recentContext: null
      }
      const context = {
        bot: {
          ...BOT,
          telegramBots: [{ telegramBotId: TG_BOT_ID, botUsername: 'kestrel_test_bot' }],
          members: [{ id: SAM, name: 'Sam', source: 'telegram', workspaceId: TG_BOT_ID }]
        },
        runtime: { parts: { bots: { telegramHost } } },
        signal: cancel.signal,
        wakingTarget: wakingChat ? { key: { source: 'telegram', externalId: wakingChat } } : null
      }
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach reads only these fields.
        return await telegramChatActions.act({ verb: 'attach', ref, args }, context as never)
      } catch (error: unknown) {
        return mapRuntimeError('attach', { runtimeId: 'rt-1' }, error).error
      }
    }

    it('sends only where a post may go, under the message it names', async () => {
      const file = { filePath: note(), text: 'Note' }
      expect(await attach('@stranger', file)).toMatchObject({ refusal: 'refused' })
      expect(await attach(`telegram:${TG_BOT_ID}:9009`, file)).toMatchObject({ refusal: 'refused' })
      // The bot has been removed from the group.
      server.setGroup(FAKE_TOKEN, GROUP, 'Launch', [Number(OWNER)])
      expect(await attach(`telegram:${TG_BOT_ID}:${GROUP}`, file)).toMatchObject({
        refusal: 'no_permission'
      })
      const ownerDm = telegramConversationExternalId({
        telegramBotId: TG_BOT_ID,
        chatId: Number(OWNER),
        kind: 'dm'
      })
      expect(await attach('owner', file, ownerDm)).toMatchObject({ refusal: 'use_reply' })
      // A file that can't go keeps its comment back too.
      expect(await attach('@sam', { ...file, filePath: join(dir, 'gone.txt') })).toMatchObject({
        refusal: 'invalid_args',
        message: "Can't send gone.txt: file not found. Nothing sent."
      })
      expect(sends()).toEqual([])

      expect(await attach(`telegram:${TG_BOT_ID}:${SAM}:42`, file)).toMatchObject({
        ok: true,
        result: { target: { ref: `telegram:840101:6001:1001` } }
      })
      expect(sends()).toMatchObject([
        { method: 'sendMessage', body: { chat_id: 6001, text: 'Note' } },
        {
          method: 'sendDocument',
          body: { chat_id: '6001', reply_parameters: '{"message_id":42}' }
        }
      ])
    })

    it.each([true, false])(
      'never sends a file twice without an answer (drop: %s)',
      async (drop) => {
        server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
          status: 500,
          errorCode: 500,
          description: 'Internal Server Error',
          drop
        })
        expect(await attach('@sam', { filePath: png(), text: 'This week' })).toMatchObject({
          code: 'connector_post_unknown',
          message:
            "Telegram didn't finish answering while sending chart.png, so it may have been sent. Check the chat before trying again. Already posted: the text."
        })
        expect(sends().map(({ method }) => method)).toEqual(['sendMessage', 'sendPhoto'])
      }
    )

    it.each([
      ['cancel', 'a refused photo', undefined, 'Request cancelled.'],
      ['disconnect', 'a moved group', -1009002, "This bot's Telegram connection changed."]
    ] as const)('starts no second send after a %s, for %s', async (stopWith, _case, to, said) => {
      server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
        status: 400,
        errorCode: 400,
        description: 'Bad Request',
        migrateToChatId: to
      })
      const args = { filePath: png(), text: 'This week' }
      expect(await attach('@sam', args, undefined, stopWith)).toMatchObject({
        ok: false,
        message: `${said} The text was posted; chart.png was not.`
      })
      expect(sends().map(({ method }) => method)).toEqual(['sendMessage', 'sendPhoto'])
    })
  })
})
