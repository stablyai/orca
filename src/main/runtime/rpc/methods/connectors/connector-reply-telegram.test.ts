import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FakeTelegramServer } from '../../../../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../../../../telegram/telegram-bot-api'
import { TelegramBridge } from '../../../../telegram/telegram-bridge'
import { TelegramStateStore } from '../../../../telegram/telegram-state-store'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { CONNECTOR_METHODS } from './connector'

const CHAT = '55555555-5555-4555-8555-555555555555'
const EXTERNAL_ID = 'telegram:810101:-100777:chain:29'
const DM = 'telegram:810101:500001:dm'
const TOKEN = '810101:TEST_ONLY_telegram_reply'
const POSTED = { status: 'posted', place: 'Telegram · test' }

let dir: string
let server: FakeTelegramServer
let stateStore: TelegramStateStore

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-telegram-reply-'))
  server = new FakeTelegramServer()
  await server.start()
  server.registerBot(TOKEN, { id: 810101, is_bot: true, first_name: 'Test' })
  stateStore = new TelegramStateStore(join(dir, 'state.json'))
})

afterEach(async () => {
  await server.close()
  await stateStore.flush()
  await rm(dir, { recursive: true, force: true })
})

function runtime(
  externalId = EXTERNAL_ID,
  ownerFolder = 'folder-scout',
  credentialBotId = 'bot-scout',
  fetchFn?: typeof fetch
) {
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: server.baseUrl, fetchFn })
  const bridge = new TelegramBridge({
    seam: () => null,
    host: () => ({}),
    stateStore,
    getClient: (id) => (id === '810101' ? client : null),
    listConnectedBotIds: () => ['810101'],
    getBotForTelegramId: () => null
  })
  return {
    bots: {
      enabled: () => true,
      list: () => [{ id: 'bot-scout', folderWorkspaceId: ownerFolder }]
    },
    getExternalConversationSeam: () => ({
      replyTarget: () => ({
        key: { source: 'telegram', externalId },
        turnId: 2,
        worktreeId: folderWorkspaceKey('folder-scout'),
        bot: { kind: 'bot', botId: 'bot-scout' },
        place: 'Telegram · test'
      })
    }),
    getConnectorCloud: () => null,
    telegramHost: {
      deliverScheduledReply: bridge.deliverScheduledReply.bind(bridge),
      getCredential: (id: string) => (id === '810101' ? { botId: credentialBotId } : null)
    }
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply's handler, called with the params and context it reads.
const replyHandler = CONNECTOR_METHODS.find((method) => method.name === 'connector.reply')!
  .handler as (params: unknown, context: unknown) => Promise<unknown>

function reply(host: ReturnType<typeof runtime>, replyId: string, text = 'build is green') {
  return replyHandler({ sessionId: CHAT, replyId, text }, { runtime: host })
}

function sends() {
  return server.recordedCalls.filter((call) => call.method === 'sendMessage')
}

it('posts only to the owning bot’s bound Telegram conversation', async () => {
  await expect(reply(runtime(), 'r1')).resolves.toEqual(POSTED)
  await expect(reply(runtime(EXTERNAL_ID, 'folder-other'), 'r2')).rejects.toThrow(
    'not_this_bots_conversation'
  )
  await expect(reply(runtime(EXTERNAL_ID, 'folder-scout', 'bot-other'), 'r3')).rejects.toThrow(
    'not_this_bots_conversation'
  )

  expect(sends().map(({ body }) => [Number(body.chat_id), body.text])).toEqual([
    [-100777, expect.stringContaining('build is green')]
  ])
})

it('posts once across concurrent and settled retries of a reply id', async () => {
  const host = runtime()
  await expect(Promise.all([reply(host, 'same'), reply(host, 'same')])).resolves.toEqual([
    POSTED,
    POSTED
  ])
  await expect(reply(host, 'same')).resolves.toEqual(POSTED)
  expect(sends()).toHaveLength(1)
})

it('retries a refused first send but does not repost after an uncertain failure', async () => {
  const host = runtime()
  server.injectNextError(TOKEN, 'sendMessage', {
    status: 429,
    errorCode: 429,
    description: 'Too Many Requests'
  })
  await expect(reply(host, 'refused')).rejects.toThrow('connector_unavailable')
  await expect(reply(host, 'refused')).resolves.toEqual(POSTED)

  server.injectNextError(TOKEN, 'sendMessage', {
    status: 503,
    errorCode: 503,
    description: 'Unavailable'
  })
  await expect(reply(host, 'uncertain')).rejects.toThrow('connector_unavailable')
  await expect(reply(host, 'uncertain')).rejects.toThrow('connector_unavailable')
  expect(sends()).toHaveLength(3)
})

it('does not retry a multi-message reply when only its first message posted', async () => {
  const content = `${'a'.repeat(4000)}\n\n${'b'.repeat(1000)}`
  const host = runtime(DM, undefined, undefined, (input, init) => {
    if (sends().length === 1) {
      server.injectNextError(TOKEN, 'sendMessage', {
        status: 429,
        errorCode: 429,
        description: 'Too Many Requests'
      })
    }
    return fetch(input, init)
  })
  await expect(reply(host, 'partial', content)).rejects.toThrow('connector_unavailable')
  await expect(reply(host, 'partial', content)).rejects.toThrow('connector_unavailable')
  expect(sends()).toHaveLength(2)
})

it('does not report an empty Telegram render as posted', async () => {
  const host = runtime(DM)
  await expect(reply(host, 'empty', '| A | B |\n| --- | --- |\n|   |   |')).rejects.toThrow(
    'the reply rendered as an empty Telegram message'
  )
  expect(sends()).toHaveLength(0)
  await expect(reply(host, 'empty')).resolves.toEqual(POSTED)
  expect(sends()).toHaveLength(1)
})
