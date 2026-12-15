import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FakeTelegramServer } from '../../../../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../../../../telegram/telegram-bot-api'
import { TelegramBridge } from '../../../../telegram/telegram-bridge'
import { TelegramStateStore } from '../../../../telegram/telegram-state-store'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { CONNECTOR_METHODS } from './connector'

const CHAT = '55555555-5555-4555-8555-555555555555'
const EXTERNAL_ID = 'telegram:810101:-100777:chain:29'

function runtime(
  deliver: (id: string, md: string) => Promise<boolean>,
  ownerFolder: string,
  credentialBotId = 'bot-scout'
) {
  return {
    bots: {
      enabled: () => true,
      list: () => [{ id: 'bot-scout', folderWorkspaceId: ownerFolder }]
    },
    getExternalConversationSeam: () => ({
      replyTarget: () => ({
        key: { source: 'telegram', externalId: EXTERNAL_ID },
        turnId: 2,
        worktreeId: folderWorkspaceKey('folder-scout'),
        bot: { kind: 'bot', botId: 'bot-scout' },
        place: 'Telegram · test'
      })
    }),
    getConnectorCloud: () => null,
    telegramHost: {
      deliverScheduledReply: deliver,
      getCredential: (id: string) => (id === '810101' ? { botId: credentialBotId } : null)
    }
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply's handler, called with the params and context it reads.
const replyHandler = CONNECTOR_METHODS.find((method) => method.name === 'connector.reply')!
  .handler as (params: unknown, context: unknown) => Promise<unknown>

it('posts only to the owning bot’s bound Telegram conversation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-telegram-reply-'))
  const server = new FakeTelegramServer()
  try {
    const apiBaseUrl = await server.start()
    const token = '810101:TEST_ONLY_telegram_reply'
    server.registerBot(token, { id: 810101, is_bot: true, first_name: 'Test' })
    const client = new TelegramBotApiClient({ token, apiBaseUrl })
    const bridge = new TelegramBridge({
      seam: () => null,
      host: () => ({}),
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      getClient: (id) => (id === '810101' ? client : null),
      listConnectedBotIds: () => ['810101'],
      getBotForTelegramId: () => null
    })
    const deliver = bridge.deliverScheduledReply.bind(bridge)
    await expect(
      replyHandler(
        { sessionId: CHAT, replyId: 'r1', text: 'build is green' },
        { runtime: runtime(deliver, 'folder-scout') }
      )
    ).resolves.toEqual({ status: 'posted', place: 'Telegram · test' })

    await expect(
      replyHandler(
        { sessionId: CHAT, replyId: 'r2', text: 'x' },
        { runtime: runtime(deliver, 'folder-other') }
      )
    ).rejects.toThrow('not_this_bots_conversation')
    await expect(
      replyHandler(
        { sessionId: CHAT, replyId: 'r3', text: 'stale link' },
        { runtime: runtime(deliver, 'folder-scout', 'bot-other') }
      )
    ).rejects.toThrow('not_this_bots_conversation')

    const posts = server.recordedCalls.filter((call) => call.method === 'sendMessage')
    expect(posts.map(({ body }) => [Number(body.chat_id), body.text])).toEqual([
      [-100777, expect.stringContaining('build is green')]
    ])
  } finally {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
