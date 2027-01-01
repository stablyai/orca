// Real-wiring tests: connector.reply RPC -> sendLocalFiles -> TelegramBridge -> TelegramBotApiClient -> FakeTelegramServer.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  // Orca remembers each reply it tried, so no two tests share one.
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
    return async (input: { text?: string; files: string[]; again?: true }) => {
      replySeq += input.again ? 0 : 1
      const params = {
        sessionId: SESSION_ID,
        replyId: `tg-reply-${replySeq}`,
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

  describe('a reply with words and a file', () => {
    const externalId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: -100123,
      kind: 'chain',
      rootMessageId: 12
    })
    const text = '@robin_test_bot **read this**'
    const caption = '@robin_test_bot <b>read this</b>\n\n<i>Kestrel</i>'
    const file = () => join(dir, 'one.zip')
    const sends = () =>
      server.recordedCalls.map(({ method, body }) => [
        method,
        String(body.caption ?? body.text ?? '').replaceAll('\r\n', '\n')
      ])

    beforeEach(() => writeFileSync(file(), 'fixture'))

    it('names another bot in the message that has the file, and never posts the words again', async () => {
      const reply = makeRpc(externalId)
      expect((await reply({ text, files: [file(), file()] })).ok).toBe(true)
      expect((await reply({ text, files: [file()], again: true })).ok).toBe(true)
      await bridge.drainReplies()
      expect(sends()).toEqual([
        ['sendDocument', caption],
        ['sendDocument', ''],
        ['sendDocument', '']
      ])
      expect(await journal.readOwed(`telegram:${TG_BOT_ID}`, null, 5)).toEqual([])
    })

    it.each([
      [false, 'Queued: the text; send only the rest.'],
      [true, 'Check the chat before trying again. Queued: the text.']
    ])(
      'posts the saved words, then what came later, if the file fails (drop: %s)',
      async (drop, said) => {
        let owed: unknown
        server.injectNextError(FAKE_TOKEN, 'sendDocument', {
          status: 403,
          errorCode: 403,
          description: 'Forbidden',
          drop
        })
        // Said right after the words are saved, under an id that sorts before theirs.
        journal.enqueueFilled = async (row) => {
          enqueueFilledJournalConnectorReply(db, row)
          return enqueueFilledJournalConnectorReply(db, {
            ...row,
            deliveryId: 'report:000000000later',
            prose: 'later',
            filledAt: row.filledAt + 1
          })
        }
        const sendDocument = TelegramBotApiClient.prototype.sendDocument
        const upload = vi
          .spyOn(TelegramBotApiClient.prototype, 'sendDocument')
          .mockImplementation(async function (this: TelegramBotApiClient, params) {
            await bridge.drainReplies()
            owed = await journal.readOwed(`telegram:${TG_BOT_ID}`, null, 5)
            return sendDocument.call(this, params)
          })
        const reply = await makeRpc(externalId)({ text, files: [file()] })
        upload.mockRestore()
        expect(owed).toMatchObject([{ fill: { prose: 'later' } }, { fill: { prose: text } }])
        expect(reply).toMatchObject({ error: { message: expect.stringContaining(said) } })
        await bridge.drainReplies()
        expect(sends()).toEqual([
          ['sendDocument', caption],
          ['sendMessage', caption],
          ['sendMessage', 'later\n\n<i>Kestrel</i>']
        ])
      }
    )

    it('sends a picture once more with plain words when Telegram refuses their formatting', async () => {
      const picture = join(dir, 'chart.png')
      writeFileSync(picture, PNG_BYTES)
      server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
        status: 400,
        errorCode: 400,
        description: "Bad Request: can't parse entities"
      })
      expect((await makeRpc(externalId)({ text, files: [picture] })).ok).toBe(true)
      await bridge.drainReplies()
      expect(sends()).toEqual([
        ['sendPhoto', caption],
        ['sendPhoto', '@robin_test_bot read this\n\nKestrel']
      ])
    })

    it('posts words too long for a caption before the file', async () => {
      const long = 'x'.repeat(1016)
      expect((await makeRpc(externalId)({ text: long, files: [file()] })).ok).toBe(true)
      expect(sends()).toEqual([
        ['sendMessage', `${long}\n\n<i>Kestrel</i>`],
        ['sendDocument', '']
      ])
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
        result: { target: { ref: `telegram:840101:6001:1000` } }
      })
      expect(sends()).toMatchObject([
        {
          method: 'sendDocument',
          body: { chat_id: '6001', caption: 'Note', reply_parameters: '{"message_id":42}' }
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
            "Telegram didn't finish answering while sending chart.png with the text, so it may have been sent. Check the chat before trying again."
        })
        expect(sends().map(({ method }) => method)).toEqual(['sendPhoto'])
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
        message: `${said} Nothing sent.`
      })
      expect(sends().map(({ method }) => method)).toEqual(['sendPhoto'])
    })
  })
})
