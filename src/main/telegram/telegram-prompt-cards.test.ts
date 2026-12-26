import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const NOW = 1_700_000_100_000
const CRED: TelegramBotCredential = {
  telegramBotId: '100001001',
  botToken: TOKEN,
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}
const DM = 'telegram:100001001:500001:dm'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function createHarness() {
  const fake = new FakeTelegramServer()
  const baseUrl = await fake.start()
  cleanups.push(() => fake.close())
  fake.registerBot(TOKEN, { id: 100001001, is_bot: true, first_name: 'Scout' })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-prompt-cards-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: baseUrl })
  const bot = BotSchema.parse({
    id: 'bot-scout',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'ws-scout',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
  const router = new TelegramRouter({
    stateStore,
    recentContext: new TelegramRecentContext(),
    getBot: () => bot,
    now: () => NOW
  })
  let listener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
  let nextAnswer: Delivery = { outcome: 'accepted' }
  const answer = vi.fn(async () => nextAnswer)
  let openAsync: { itemId: string; text: string; header?: string } | null = null
  const openAsyncQuestion = vi.fn(async () => openAsync)
  const seam = {
    watch: (_h: unknown, cb: (e: ConversationEvent | ConversationSnapshot) => void) => {
      listener = cb
      return () => {
        listener = null
      }
    },
    answer,
    openAsyncQuestion
  }
  const bridge = new TelegramBridge({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prompt-card path calls only watch and answer
    seam: () => seam as unknown as ExternalConversationSeam,
    host: () => ({}),
    stateStore,
    getClient: () => client,
    listConnectedBotIds: () => ['100001001'],
    getBotForTelegramId: () => bot,
    now: () => NOW
  })
  bridge.startWatching()
  cleanups.push(() => bridge.stopWatching())

  const emit = (externalId: string, e: Record<string, unknown>) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call passes a complete event of its kind
    listener!({
      conversation: { source: 'telegram', externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pane-1',
      ...e
    } as ConversationEvent)
  const sent = (text: string) =>
    fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes(text)
    )
  const edits = (text: string) =>
    fake.recordedCalls
      .filter((c) => c.method === 'editMessageText' && String(c.body.text ?? '').includes(text))
      .map((c) => String(c.body.text))
  let updateId = 900
  const tap = async (
    text: string,
    opts?: {
      from?: { id: number; first_name: string }
      data?: string
      messageText?: string
      messageId?: number
    }
  ) => {
    const sentCall = opts?.data ? undefined : sent(text)[0]
    const data =
      opts?.data ??
      /"callback_data":"([^"]+)"/.exec(JSON.stringify(sentCall!.body.reply_markup))![1]
    const messageId = opts?.messageId ?? (sentCall ? 100 : 200)
    const routed = await router.routeUpdate(CRED, {
      update_id: updateId++,
      callback_query: {
        id: `cb-${updateId}`,
        from: { ...(opts?.from ?? { id: 500001, first_name: 'Maya' }), is_bot: false },
        message: {
          message_id: messageId,
          date: NOW,
          chat: { id: 500001, type: 'private' },
          text: opts?.messageText ?? String(sentCall?.body.text ?? text)
        },
        data
      }
    })
    if (routed.kind === 'callback') {
      await bridge.handleCallback(routed)
    }
  }
  return {
    fake,
    client,
    bot,
    answer,
    openAsyncQuestion,
    emit,
    sent,
    edits,
    tap,
    setNextAnswer: (d: Delivery) => (nextAnswer = d),
    setOpenAsync: (q: { itemId: string; text: string; header?: string } | null) => (openAsync = q)
  }
}

const approval = (
  promptId: string,
  tool: string,
  raisedBy: 'conversation' | 'orca' = 'conversation'
): ConnectorPrompt => ({
  promptId,
  kind: 'approval',
  tool,
  summary: `${tool} summary`,
  options: [{ id: 'allow', label: 'Allow' }],
  raisedBy
})

it('refuses a stale Telegram tap without reopening the card', async () => {
  const h = await createHarness()
  h.emit(DM, { kind: 'prompt', prompt: approval('p-stale', 'stale') })
  await vi.waitFor(() => expect(h.sent('stale summary')).toHaveLength(1))

  h.setNextAnswer({ outcome: 'refused', reason: 'prompt_not_pending' })
  await h.tap('stale summary')
  expect(h.edits('stale summary')).toEqual([
    'stale\n\nstale summary\n\nThis prompt is no longer pending.'
  ])
  await h.tap('stale summary')
  expect(h.answer).toHaveBeenCalledTimes(1)
  expect(
    h.fake.recordedCalls.filter(
      (c) =>
        c.method === 'answerCallbackQuery' && c.body.text === 'This prompt is no longer pending.'
    )
  ).toHaveLength(1)
})

it('never rewrites a settled Telegram card on double tap, two people, or after Orca answers', async () => {
  const h = await createHarness()
  h.bot.members.push({
    id: '500002',
    name: 'Leo',
    source: 'telegram',
    workspaceId: '100001001'
  })

  // 1) Double tap on a blocking approval keeps the first tap's label and only toasts on tap 2.
  h.emit(DM, { kind: 'prompt', prompt: approval('p-dbl', 'Bash') })
  await vi.waitFor(() => expect(h.sent('Bash summary')).toHaveLength(1))
  await h.tap('Bash summary')
  await h.tap('Bash summary')
  expect(h.edits('Bash summary')).toEqual(['Bash\n\nBash summary\n\n✓ Allow by Maya'])
  expect(h.answer).toHaveBeenCalledTimes(1)

  // 2) Two people tapping one question: second person gets toast only, never overwrites card.
  h.emit(DM, {
    kind: 'prompt',
    prompt: {
      promptId: 'p-two',
      kind: 'question',
      question: 'Pick a color?',
      options: [{ id: '1', label: 'Red' }],
      byReply: true,
      outlivesTurn: true,
      raisedBy: 'conversation'
    }
  })
  await vi.waitFor(() => expect(h.sent('Pick a color?')).toHaveLength(1))
  await h.tap('Pick a color?')
  await h.tap('Pick a color?', { from: { id: 500002, first_name: 'Leo' } })
  expect(h.edits('Pick a color?')).toEqual(['Pick a color?\n\n✓ Selected: Red by Maya'])
  expect(h.answer).toHaveBeenCalledTimes(2)

  // 3) Card answered in Orca keeps its Orca label when tapped afterwards in Telegram.
  h.emit(DM, { kind: 'prompt', prompt: approval('p-orca', 'Edit') })
  await vi.waitFor(() => expect(h.sent('Edit summary')).toHaveLength(1))
  h.emit(DM, {
    kind: 'prompt',
    prompt: approval('p-orca', 'Edit'),
    answered: true,
    answeredWith: 'Allow'
  })
  await vi.waitFor(() => expect(h.edits('Edit summary')).toHaveLength(1))
  await h.tap('Edit summary')
  expect(h.edits('Edit summary')).toEqual(['Edit\n\nEdit summary\n\n✓ Allow in Orca'])
})
