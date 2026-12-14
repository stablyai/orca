import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const FAKE_TOKEN = ['100001001', `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000
const CRED: TelegramBotCredential = {
  telegramBotId: '100001001',
  botToken: FAKE_TOKEN,
  botUsername: 'scout_a8f29c10fe_bot',
  botName: 'Scout',
  botId: 'bot-scout',
  ownerUserId: '500001',
  ownerName: 'Maya Lin',
  ownerUsername: 'mayalin',
  updatedAt: '2026-12-09T00:00:00.000Z'
}

function makeBot(): Bot {
  return BotSchema.parse({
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
    telegramMirror: true,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000
  })
}

function extractFirstCallbackData(replyMarkup: unknown): string {
  if (
    typeof replyMarkup !== 'object' ||
    replyMarkup === null ||
    !('inline_keyboard' in replyMarkup)
  ) {
    return ''
  }
  const kb = replyMarkup.inline_keyboard
  const btn: unknown = Array.isArray(kb) && Array.isArray(kb[0]) ? kb[0][0] : null
  return typeof btn === 'object' &&
    btn !== null &&
    'callback_data' in btn &&
    typeof btn.callback_data === 'string'
    ? btn.callback_data
    : ''
}

const dirs: string[] = []
const servers: FakeTelegramServer[] = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeDummyHost(): ExternalConversationHost {
  return {}
}

async function createHarness() {
  const fake = new FakeTelegramServer()
  servers.push(fake)
  const baseUrl = await fake.start()
  fake.registerBot(FAKE_TOKEN, {
    id: 100001001,
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_a8f29c10fe_bot'
  })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-bridge-'))
  dirs.push(dir)
  const stateStore = new TelegramStateStore(join(dir, 'state.json'))
  const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
  const bot = makeBot()
  const router = new TelegramRouter({
    stateStore,
    recentContext: new TelegramRecentContext(),
    getBot: () => bot,
    now: () => FIXED_NOW_MS
  })
  return { fake, stateStore, client, bot, router }
}

it('retires pending prompt cards on supersede, turn end, and refused stale clicks', async () => {
  const { fake, stateStore, client, bot, router } = await createHarness()
  let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
  const answerSpy = vi.fn(async () => ({
    outcome: 'refused' as const,
    reason: 'prompt_not_pending' as const
  }))
  const seamStub: Pick<ExternalConversationSeam, 'watch' | 'answer'> = {
    watch: (_h, cb) => {
      watchListener = cb
      return () => {
        watchListener = null
      }
    },
    answer: answerSpy
  }
  const bridge = new TelegramBridge({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double exercising watch+answer only
    seam: () => seamStub as ExternalConversationSeam,
    host: makeDummyHost,
    stateStore,
    getClient: (id) => (id === '100001001' ? client : null),
    listConnectedBotIds: () => ['100001001'],
    getBotForTelegramId: () => bot,
    now: () => FIXED_NOW_MS
  })
  bridge.startWatching()
  const externalId = 'telegram:100001001:500001:dm'
  const base = {
    conversation: { source: 'telegram' as const, externalId },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1'
  }
  const prompt = (promptId: string, tool: string): ConnectorPrompt => ({
    promptId,
    kind: 'approval',
    tool,
    summary: `${tool} summary`,
    options: [{ id: 'allow', label: 'Allow' }],
    raisedBy: 'conversation'
  })
  const sentWith = (text: string) =>
    fake.recordedCalls.filter(
      (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes(text)
    )
  const editedWith = (text: string) =>
    fake.recordedCalls.filter(
      (c) => c.method === 'editMessageText' && String(c.body.text ?? '').includes(text)
    )

  watchListener!({ ...base, kind: 'prompt', prompt: prompt('p-1', 'first') })
  await vi.waitFor(() => expect(sentWith('first summary')).toHaveLength(1))
  watchListener!({ ...base, kind: 'prompt', prompt: prompt('p-1', 'first') })
  watchListener!({ ...base, kind: 'prompt', prompt: prompt('p-2', 'second') })
  await vi.waitFor(() => expect(sentWith('second summary')).toHaveLength(1))
  expect(sentWith('first summary')).toHaveLength(1)
  await vi.waitFor(() => expect(editedWith('first summary')).toHaveLength(1))
  expect(String(editedWith('first summary')[0]!.body.text)).toContain(
    'This prompt is no longer pending.'
  )

  // A stale turn end must not retire the newer turn's live prompt.
  watchListener!({ ...base, kind: 'turn-started', at: 100 })
  watchListener!({ ...base, kind: 'turn-started', at: 200 })
  watchListener!({ ...base, kind: 'turn-ended', turnId: 100, stopReason: 'success', at: 210 })
  watchListener!({ ...base, kind: 'turn-ended', turnId: null, stopReason: 'success', at: 211 })
  watchListener!({
    ...base,
    kind: 'prompt',
    prompt: prompt('p-2', 'second'),
    answered: true,
    answeredWith: 'Allow'
  })
  await vi.waitFor(() =>
    expect(String(editedWith('second summary').at(-1)?.body.text)).toContain('✓ Allow in Orca')
  )

  watchListener!({ ...base, kind: 'prompt', prompt: prompt('p-3', 'third') })
  await vi.waitFor(() => expect(sentWith('third summary')).toHaveLength(1))
  watchListener!({
    ...base,
    kind: 'turn-ended',
    turnId: 200,
    stopReason: 'cancellation',
    at: 220
  })
  await vi.waitFor(() => expect(editedWith('third summary')).toHaveLength(1))
  expect(String(editedWith('third summary')[0]!.body.text)).toContain(
    'This prompt is no longer pending.'
  )

  // A click that reaches the seam after the prompt disappeared closes the card instead of restoring it.
  watchListener!({ ...base, kind: 'prompt', prompt: prompt('p-4', 'fourth') })
  await vi.waitFor(() => expect(sentWith('fourth summary')).toHaveLength(1))
  const callbackData = extractFirstCallbackData(sentWith('fourth summary')[0]!.body.reply_markup)
  const tap = await router.routeUpdate(CRED, {
    update_id: 911,
    callback_query: {
      id: 'cb-stale',
      from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
      data: callbackData
    }
  })
  if (tap.kind === 'callback') {
    await bridge.handleCallback(tap)
  }
  await vi.waitFor(() => expect(editedWith('fourth summary')).toHaveLength(1))
  expect(String(editedWith('fourth summary')[0]!.body.text)).toContain(
    'This prompt is no longer pending.'
  )
  const secondTap = await router.routeUpdate(CRED, {
    update_id: 912,
    callback_query: {
      id: 'cb-stale-2',
      from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
      data: callbackData
    }
  })
  if (secondTap.kind === 'callback') {
    await bridge.handleCallback(secondTap)
  }
  expect(answerSpy).toHaveBeenCalledTimes(1)
  bridge.stopWatching()
})

it('masks raisedBy=orca prompts in groups, lets invited members approve, refuses strangers, and delivers scheduled replies', async () => {
  const { fake, stateStore, client, bot, router } = await createHarness()
  bot.members = [{ id: '600001', name: 'Sam Rivera', source: 'telegram', workspaceId: '100001001' }]
  let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
  const answerSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
  const seamStub: Pick<ExternalConversationSeam, 'watch' | 'answer'> = {
    watch: (_h, cb) => {
      watchListener = cb
      return () => {
        watchListener = null
      }
    },
    answer: answerSpy
  }
  const bridge = new TelegramBridge({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double exercising watch+answer only
    seam: () => seamStub as ExternalConversationSeam,
    host: makeDummyHost,
    stateStore,
    getClient: (id) => (id === '100001001' ? client : null),
    listConnectedBotIds: () => ['100001001'],
    getBotForTelegramId: () => bot,
    now: () => FIXED_NOW_MS
  })
  bridge.startWatching()

  // Group prompt raised by Orca masks sensitive tool/summary details.
  watchListener!({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1',
    prompt: {
      kind: 'approval',
      promptId: 'prompt-orca',
      tool: 'bash',
      summary: 'SECRET_TOKEN_CMD',
      raisedBy: 'orca',
      options: [{ id: 'allow', label: 'PRIVATE_PROJECT_NAME' }]
    }
  })
  await vi.waitFor(() => {
    expect(
      fake.recordedCalls.some(
        (c) => c.method === 'sendMessage' && c.body.text === 'Needs attention in Orca.'
      )
    ).toBe(true)
  })
  expect(JSON.stringify(fake.recordedCalls)).not.toMatch(/SECRET_TOKEN_CMD|PRIVATE_PROJECT_NAME/)

  // A prompt longer than one Telegram message is cut to fit instead of being rejected.
  watchListener!({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: 'telegram:100001001:500009:dm' },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1',
    prompt: {
      kind: 'approval',
      promptId: 'prompt-long',
      tool: 'bash',
      summary: 'L'.repeat(5000),
      raisedBy: 'conversation',
      options: [{ id: 'allow', label: 'Approve' }]
    }
  })
  await vi.waitFor(() => {
    expect(
      fake.recordedCalls.some(
        (c) => c.method === 'sendMessage' && String(c.body.text ?? '').length === 4096
      )
    ).toBe(true)
  })

  // Conversation DM prompt shows summary, refuses strangers, and allows owner or invited members to approve.
  watchListener!({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1',
    prompt: {
      kind: 'approval',
      promptId: 'prompt-1',
      tool: 'bash',
      summary: 'Run database migration?',
      raisedBy: 'conversation',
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
          String(c.body.text ?? '').includes('Run database migration?')
      )
    ).toBe(true)
  })

  const sentPrompt = fake.recordedCalls.find(
    (c) =>
      c.method === 'sendMessage' && String(c.body.text ?? '').includes('Run database migration?')
  )
  const approveData = extractFirstCallbackData(sentPrompt?.body.reply_markup)
  expect(approveData).toMatch(/^p:[0-9a-f]+:0$/)
  expect(approveData.length).toBeLessThanOrEqual(64)

  const unauth = await router.routeUpdate(CRED, {
    update_id: 901,
    callback_query: {
      id: 'cb-unauth',
      from: { id: 999999, is_bot: false, first_name: 'Intruder' },
      data: approveData
    }
  })
  if (unauth.kind === 'callback') {
    await bridge.handleCallback(unauth)
  }
  expect(answerSpy).not.toHaveBeenCalled()
  expect(
    fake.recordedCalls.some(
      (c) =>
        c.method === 'answerCallbackQuery' &&
        c.body.callback_query_id === 'cb-unauth' &&
        c.body.text === 'Only the owner or invited people can answer this.' &&
        c.body.show_alert === true
    )
  ).toBe(true)

  // A failed callback acknowledgement, then a refused answer: no check mark, prompt still open.
  const tapAsOwner = async (updateId: number) => {
    const tap = await router.routeUpdate(CRED, {
      update_id: updateId,
      callback_query: {
        id: `cb-owner-${updateId}`,
        from: { id: 500001, is_bot: false, first_name: 'Maya', last_name: 'Lin' },
        data: approveData
      }
    })
    if (tap.kind === 'callback') {
      await bridge.handleCallback(tap)
    }
  }
  fake.injectNextError(FAKE_TOKEN, 'answerCallbackQuery', {
    status: 500,
    errorCode: 500,
    description: 'Internal Server Error'
  })
  await tapAsOwner(902)
  expect(answerSpy).not.toHaveBeenCalled()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one refused Delivery from the accepted-only spy
  answerSpy.mockResolvedValueOnce({ outcome: 'refused', reason: 'chat_gone' } as never)
  await tapAsOwner(903)
  expect(fake.recordedCalls.some((c) => c.method === 'editMessageText')).toBe(false)
  await tapAsOwner(904)
  expect(fake.recordedCalls.some((c) => c.method === 'editMessageText')).toBe(true)
  expect(answerSpy).toHaveBeenCalledWith(
    expect.anything(),
    { source: 'telegram', externalId: 'telegram:100001001:500001:dm' },
    'prompt-1',
    'allow'
  )

  // Invited member can approve an approval prompt in a group thread; stranger is refused.
  watchListener!({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
    worktreeId: 'ws-scout',
    paneKey: 'pane-1',
    prompt: {
      kind: 'approval',
      promptId: 'prompt-member',
      tool: 'bash',
      summary: 'Deploy staging?',
      raisedBy: 'conversation',
      options: [
        { id: 'allow', label: 'Approve' },
        { id: 'deny', label: 'Deny' }
      ]
    }
  })
  await vi.waitFor(() => {
    expect(
      fake.recordedCalls.some(
        (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Deploy staging?')
      )
    ).toBe(true)
  })
  const memberPrompt = fake.recordedCalls.find(
    (c) => c.method === 'sendMessage' && String(c.body.text ?? '').includes('Deploy staging?')
  )
  const memberApproveData = extractFirstCallbackData(memberPrompt?.body.reply_markup)
  const memberTap = await router.routeUpdate(CRED, {
    update_id: 905,
    callback_query: {
      id: 'cb-member',
      from: { id: 600001, is_bot: false, first_name: 'Sam', last_name: 'Rivera' },
      data: memberApproveData
    }
  })
  if (memberTap.kind === 'callback') {
    await bridge.handleCallback(memberTap)
  }
  expect(answerSpy).toHaveBeenCalledWith(
    expect.anything(),
    { source: 'telegram', externalId: 'telegram:100001001:-100500:chain:1' },
    'prompt-member',
    'allow'
  )
  expect(
    fake.recordedCalls.some(
      (c) =>
        c.method === 'editMessageText' &&
        String(c.body.text ?? '').includes('✓ Approve by Sam Rivera')
    )
  ).toBe(true)

  expect(
    await bridge.deliverScheduledReply('telegram:100001001:500001:dm', '**Daily summary**')
  ).toBe(true)
  expect(
    fake.recordedCalls.some(
      (c) =>
        c.method === 'sendMessage' && String(c.body.text ?? '').includes('<b>Daily summary</b>')
    )
  ).toBe(true)
  bridge.stopWatching()
})
