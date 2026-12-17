import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const BOT_ID = '100001001'
const GROUP_ID = -100500
const CHAIN = `telegram:${BOT_ID}:${GROUP_ID}:chain:101`

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it('adds a posted prompt message to its group chain so a reply to it continues the chain', async () => {
  const fake = new FakeTelegramServer()
  const baseUrl = await fake.start()
  cleanups.push(() => fake.close())
  fake.registerBot(TOKEN, { id: 100001001, is_bot: true, first_name: 'Scout' })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-prompt-reply-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  await stateStore.bindThread(BOT_ID, {
    conversationId: CHAIN,
    botId: 'bot-scout',
    chatId: GROUP_ID,
    kind: 'chain',
    rootMessageId: 101,
    messageIds: [101],
    updatedAt: 0
  })

  let emit: (e: ConversationEvent | ConversationSnapshot) => void = () => {}
  const seam: Pick<ExternalConversationSeam, 'watch'> = {
    watch: (_host, listener) => {
      emit = listener
      return () => {}
    }
  }
  const bridge = new TelegramBridge({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double exercising watch only
    seam: () => seam as ExternalConversationSeam,
    host: () => ({}),
    stateStore,
    getClient: () => new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl }),
    listConnectedBotIds: () => [BOT_ID],
    getBotForTelegramId: () => null,
    now: () => 0
  })
  bridge.startWatching()
  cleanups.push(() => bridge.stopWatching())

  emit({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: CHAIN },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1',
    prompt: {
      kind: 'approval',
      promptId: 'prompt-1',
      tool: 'bash',
      summary: 'Deploy to the staging namespace?',
      raisedBy: 'conversation',
      options: [{ id: 'allow', label: 'Approve' }]
    }
  })

  await vi.waitFor(() =>
    expect(stateStore.findThreadByReply(BOT_ID, GROUP_ID, 101)?.messageIds).toEqual([
      101,
      expect.any(Number)
    ])
  )
  expect(fake.recordedCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(1)
})
