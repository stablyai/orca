// Real-wiring tests: connector.reply RPC -> sendLocalFiles -> TelegramBridge -> TelegramBotApiClient -> FakeTelegramServer.
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConnectorReply } from '../../shared/rpc-contract/connectors/connector-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { queueLocalReply } from '../external-conversations/local-connector-replies'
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
import { TelegramApiError } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { isTelegramFileRefusedError } from './telegram-bridge-delivery'
import { TelegramStateStore } from './telegram-state-store'

const SESSION_ID = '99999999-9999-4999-8999-999999999999'
const TG_BOT_ID = '840101'
const FAKE_TOKEN = `${TG_BOT_ID}:TEST_ONLY_kestrel_${'k'.repeat(20)}`
const BOT = { id: 'bot-kestrel', name: 'Kestrel', folderWorkspaceId: 'folder-kestrel' }

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 1])
const WEBP_BYTES = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1')
const GIF_BYTES = Buffer.from('GIF89a000000')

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
  let replySeq: number

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-tg-outbound-files-'))
    db = new Database(join(dir, 'journal.db'))
    migrateJournalDomainSchema(db)
    replySeq = 0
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
      bots: { enabled: () => true, list: () => [BOT] },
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
          : { bridge, repliesFilled: () => void bridge.drainReplies(TG_BOT_ID) }
    }
    return async (input: { text?: string; files: string[] }) => {
      replySeq += 1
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

  it('drains words first, sends PNG/JPEG/WebP as photos and GIF/PDF/>10 MB images as documents without captions', async () => {
    const extId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 50010,
      kind: 'dm'
    })
    await queueLocalReply(journal, {
      paneKey: `chat:${SESSION_ID}`,
      replyId: 'earlier-words',
      key: { source: 'telegram', externalId: extId },
      text: 'Building the pack…',
      turnId: 1
    })
    const pngPath = join(dir, 'shot.png')
    const jpgPath = join(dir, 'photo.jpg')
    const webpPath = join(dir, 'badge.webp')
    const gifPath = join(dir, 'loop.gif')
    const pdfPath = join(dir, 'summary.pdf')
    const bigPngPath = join(dir, 'big.png')
    writeFileSync(pngPath, PNG_BYTES)
    writeFileSync(jpgPath, JPEG_BYTES)
    writeFileSync(webpPath, WEBP_BYTES)
    writeFileSync(gifPath, GIF_BYTES)
    writeFileSync(pdfPath, '%PDF-1.4 sample')
    writeFileSync(bigPngPath, PNG_BYTES)
    truncateSync(bigPngPath, 11 * 1024 * 1024)

    const call = makeRpc(extId)
    const res = await call({
      text: 'Files attached below.',
      files: [pngPath, jpgPath, webpPath, gifPath, pdfPath, bigPngPath]
    })
    expect(res).toEqual({
      ok: true,
      result: { status: 'posted', place: 'the Telegram DM', local: true, files: 6, posts: 6 }
    })
    expect(server.recordedCalls.map((c) => c.method)).toEqual([
      'sendMessage',
      'sendMessage',
      'sendPhoto',
      'sendPhoto',
      'sendPhoto',
      'sendDocument',
      'sendDocument',
      'sendDocument'
    ])
    const fileCalls = server.recordedCalls.slice(2)
    expect(fileCalls.map((c) => c.body._filename)).toEqual([
      'shot.png',
      'photo.jpg',
      'badge.webp',
      'loop.gif',
      'summary.pdf',
      'big.png'
    ])
    // One message per file, no captions, no DM reply_parameters or thread id.
    expect(fileCalls.every((c) => c.body.caption === undefined)).toBe(true)
    expect(fileCalls.every((c) => c.body.message_thread_id === undefined)).toBe(true)
    expect(fileCalls.every((c) => c.body.reply_parameters === undefined)).toBe(true)
  })

  it('retries a refused photo once as a document and widens file-refused detection to photos', async () => {
    const extId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 50010,
      kind: 'dm'
    })
    const imgPath = join(dir, 'tall.png')
    writeFileSync(imgPath, PNG_BYTES)
    const call = makeRpc(extId)

    // Invalid photo dimensions -> definite 400 refusal -> falls back once to sendDocument.
    server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: PHOTO_INVALID_DIMENSIONS'
    })
    expect((await call({ files: [imgPath] })).ok).toBe(true)
    expect(server.recordedCalls.map((c) => c.method)).toEqual(['sendPhoto', 'sendDocument'])

    // Chat blocks photos only -> falls back once to sendDocument.
    const before = server.recordedCalls.length
    server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: not enough rights to send photos to the chat'
    })
    expect((await call({ files: [imgPath] })).ok).toBe(true)
    expect(server.recordedCalls.slice(before).map((c) => c.method)).toEqual([
      'sendPhoto',
      'sendDocument'
    ])

    // Chat blocks all media -> photo refused + doc refused -> reports chat_blocks_files.
    server.injectNextError(FAKE_TOKEN, 'sendPhoto', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: CHAT_SEND_MEDIA_FORBIDDEN'
    })
    server.injectNextError(FAKE_TOKEN, 'sendDocument', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: CHAT_SEND_MEDIA_FORBIDDEN'
    })
    const blocked = await call({ files: [imgPath] })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.error.code).toBe('connector_refused')
      expect(blocked.error.message).toContain("doesn't allow sending files")
    }

    for (const description of [
      'Bad Request: not enough rights to send photos to the chat',
      'Bad Request: CHAT_SEND_PHOTOS_FORBIDDEN',
      'Bad Request: not enough rights to send documents to the chat',
      'Bad Request: CHAT_SEND_DOCS_FORBIDDEN',
      'Bad Request: not enough rights to send media to the chat',
      'Bad Request: CHAT_SEND_MEDIA_FORBIDDEN'
    ]) {
      expect(
        isTelegramFileRefusedError(
          new TelegramApiError({ method: 'sendPhoto', httpStatus: 400, description })
        )
      ).toBe(true)
    }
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

  it('reports a file that vanished before the upload as unreadable, not refused by Telegram', async () => {
    const extId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 50010,
      kind: 'dm'
    })
    const docPath = join(dir, 'summary.pdf')
    writeFileSync(docPath, '%PDF-1.4 sample')
    const laterPath = join(dir, 'later.pdf')
    writeFileSync(laterPath, '%PDF-1.4 sample')
    const addMessageToThread = stateStore.addMessageToThread.bind(stateStore)
    stateStore.addMessageToThread = (...args) => {
      rmSync(laterPath)
      return addMessageToThread(...args)
    }

    const res = await makeRpc(extId)({ files: [docPath, laterPath] })
    expect(res).toMatchObject({
      ok: false,
      error: {
        code: 'connector_invalid_request',
        message:
          "Can't send later.pdf: the file couldn't be read. Already posted: summary.pdf; send only the rest."
      }
    })
    expect(server.recordedCalls.map((c) => c.method)).toEqual(['sendDocument'])
  })

  it('refuses >50 MB and empty files upfront without sending any HTTP request', async () => {
    const extId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: 50010,
      kind: 'dm'
    })
    const emptyPath = join(dir, 'empty.txt')
    const hugePath = join(dir, 'huge.bin')
    writeFileSync(emptyPath, '')
    writeFileSync(hugePath, 'x')
    truncateSync(hugePath, 51 * 1024 * 1024)
    const call = makeRpc(extId)

    const emptyRes = await call({ files: [emptyPath] })
    expect(emptyRes.ok).toBe(false)
    if (!emptyRes.ok) {
      expect(emptyRes.error.message).toMatch(/the file is empty\. Nothing was posted\./)
    }

    const hugeRes = await call({ files: [hugePath] })
    expect(hugeRes.ok).toBe(false)
    if (!hugeRes.ok) {
      expect(hugeRes.error.message).toMatch(
        /Telegram accepts files up to 50 MB\. Nothing was posted\./
      )
    }
    expect(server.recordedCalls).toEqual([])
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

  it('keeps message_thread_id in forum topics and reply_parameters in group reply chains', async () => {
    const imgPath = join(dir, 'diagram.png')
    const docPath = join(dir, 'notes.txt')
    writeFileSync(imgPath, PNG_BYTES)
    writeFileSync(docPath, 'hello topic')

    const topicExtId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: -100777001,
      kind: 'topic',
      threadId: 42
    })
    const topicRes = await makeRpc(topicExtId)({ files: [imgPath, docPath] })
    expect(topicRes.ok).toBe(true)
    const topicCalls = server.recordedCalls
    expect(topicCalls.map((c) => c.method)).toEqual(['sendPhoto', 'sendDocument'])
    expect(topicCalls.every((c) => c.body.chat_id === '-100777001')).toBe(true)
    expect(topicCalls.every((c) => c.body.message_thread_id === '42')).toBe(true)
    expect(topicCalls.every((c) => c.body.reply_parameters === undefined)).toBe(true)

    const beforeGroup = server.recordedCalls.length
    const groupExtId = telegramConversationExternalId({
      telegramBotId: TG_BOT_ID,
      chatId: -100777002,
      kind: 'chain',
      rootMessageId: 88
    })
    await stateStore.bindThread(TG_BOT_ID, {
      conversationId: groupExtId,
      botId: BOT.id,
      chatId: -100777002,
      kind: 'chain',
      rootMessageId: 88,
      messageIds: [88],
      updatedAt: 1_800_000_000_000
    })
    const groupRes = await makeRpc(groupExtId)({ files: [imgPath, docPath] })
    expect(groupRes.ok).toBe(true)
    const groupCalls = server.recordedCalls.slice(beforeGroup)
    expect(groupCalls.map((c) => c.method)).toEqual(['sendPhoto', 'sendDocument'])
    expect(groupCalls.every((c) => c.body.chat_id === '-100777002')).toBe(true)
    expect(groupCalls.every((c) => c.body.message_thread_id === undefined)).toBe(true)
    expect(
      groupCalls.every(
        (c) =>
          typeof c.body.reply_parameters === 'string' &&
          c.body.reply_parameters.includes('"message_id":88')
      )
    ).toBe(true)
    // Sent photo/document message IDs are tracked on the group reply chain.
    expect(stateStore.findThreadByReply(TG_BOT_ID, -100777002, 1002)?.conversationId).toBe(
      groupExtId
    )
    expect(stateStore.findThreadByReply(TG_BOT_ID, -100777002, 1003)?.conversationId).toBe(
      groupExtId
    )
  })
})
