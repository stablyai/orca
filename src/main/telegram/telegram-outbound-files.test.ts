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
})
