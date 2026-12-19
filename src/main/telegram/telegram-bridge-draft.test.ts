import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BotSchema, type Bot } from '../../shared/bot-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery, ReplyTarget } from '../external-conversations/external-conversation-types'
import { AgentSessionSubscribers } from '../native-chat/agent-session-wire/publication/subscribers/structured-agent-session-subscribers'
import type { SqlAgentSessionJournal } from '../native-chat/agent-session-journal/journal-sql-store'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { telegramReplyAccount } from './telegram-addressing'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const FAKE_TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000

const CRED: TelegramBotCredential = {
  telegramBotId: BOT_ID,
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

function makeAssistantLiveItem(itemId: string, text: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: FIXED_NOW_MS,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  }
}

function stopCallbackDataOf(fake: FakeTelegramServer): string {
  const statusCall = fake.recordedCalls.findLast(
    (c) => c.method === 'sendMessage' && c.body.text === 'Working on it…'
  )
  const markup = statusCall?.body.reply_markup
  return typeof markup === 'object' &&
    markup !== null &&
    'inline_keyboard' in markup &&
    Array.isArray(markup.inline_keyboard) &&
    Array.isArray(markup.inline_keyboard[0]) &&
    typeof markup.inline_keyboard[0][0]?.callback_data === 'string'
    ? markup.inline_keyboard[0][0].callback_data
    : ''
}

describe('TelegramBridge live draft streaming integration', () => {
  const dirs: string[] = []
  const servers: FakeTelegramServer[] = []
  const bridges: TelegramBridge[] = []
  const stateStores: TelegramStateStore[] = []

  afterEach(async () => {
    for (const bridge of bridges.splice(0)) {
      bridge.stopWatching()
    }
    for (const stateStore of stateStores.splice(0)) {
      await stateStore.flush()
    }
    vi.restoreAllMocks()
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function createBridgeHarness(opts?: {
    draftThrottleMs?: number
    cancelImpl?: (
      host: ExternalConversationHost,
      key: { source: 'telegram'; externalId: string },
      receiptId: string,
      turnId?: number
    ) => Promise<Delivery>
  }) {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-draft-bridge-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    stateStores.push(stateStore)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    let draftAckCount = 0
    let draftGate: Promise<void> | null = null
    const originalDraftSend = client.sendMessageDraftWithHtmlFallback.bind(client)
    const draftSendSpy = vi.spyOn(client, 'sendMessageDraftWithHtmlFallback')
    draftSendSpy.mockImplementation((params) => {
      const gate = draftGate
      draftGate = null
      return originalDraftSend(params).then(async (ok) => {
        await gate
        draftAckCount += 1
        return ok
      })
    })
    const holdNextDraftAck = () => {
      let release = (): void => {}
      draftGate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => release()
    }
    const waitForDraftAck = async (count: number) => {
      await vi.waitFor(() => expect(draftAckCount).toBeGreaterThanOrEqual(count))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    const bot = makeBot()
    let nowMs = FIXED_NOW_MS
    let seamAvailable = true
    const replyTargets = new Map<string, ReplyTarget | null>()
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => nowMs
    })
    const subscribers = new AgentSessionSubscribers()
    const linked = new Set<string>()
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const cancelSpy = vi.fn(
      opts?.cancelImpl ??
        (async (
          _host: ExternalConversationHost,
          _key: { source: 'telegram'; externalId: string },
          _receiptId: string,
          _turnId?: number,
          _hostTurnId?: string
        ): Promise<Delivery> => ({ outcome: 'accepted' }))
    )
    const owedRows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      fillOutcomes: async () => false,
      readOwed: async () => [...owedRows],
      sent: async (rows) => {
        for (const r of rows) {
          const idx = owedRows.findIndex((o) => o.deliveryId === r.deliveryId)
          if (idx !== -1) {
            owedRows.splice(idx, 1)
          }
        }
      }
    }
    const seamStub: Pick<
      ExternalConversationSeam,
      'watch' | 'send' | 'start' | 'cancel' | 'linkedChat' | 'replyTarget'
    > & { receipts: { known: () => boolean } } = {
      receipts: { known: () => false },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: (key) =>
        linked.has(key.externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
      replyTarget: (paneKey) => replyTargets.get(paneKey) ?? null,
      start: async (_h, key) => {
        linked.add(key.externalId)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async () => ({ outcome: 'accepted' as const }),
      cancel: cancelSpy
    }
    let activeHostTurnId: string | null = 'host-turn-1'
    const chatStub = {
      observeLiveText: subscribers.observeLiveText,
      publishedWork: () =>
        activeHostTurnId ? { activeTurn: { turnId: activeHostTurnId } } : { activeTurn: null },
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } }
    }
    const host: ExternalConversationHost = {
      chat: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposing observeLiveText & publishedWork
        current: () => chatStub as never,
        ensure: async () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposing observeLiveText & publishedWork
          chatStub as never,
        onChanged: () => () => {}
      }
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for offline bridge tests
      seam: () => (seamAvailable ? (seamStub as unknown as ExternalConversationSeam) : null),
      host: () => host,
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      replyJournal: () => journal,
      now: () => nowMs,
      draftThrottleMs: opts?.draftThrottleMs ?? 0,
      statusThrottleMs: 0
    })
    bridges.push(bridge)

    const setReplyTarget = (paneKey: string, externalId: string, turnId: number | null) => {
      replyTargets.set(
        paneKey,
        turnId === null
          ? null
          : {
              key: { source: 'telegram', externalId },
              turnId,
              worktreeId: 'ws-scout',
              place: 'DM'
            }
      )
    }

    const publishLive = (itemId: string, text: string) => {
      const items = [makeAssistantLiveItem(itemId, text)]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal unused when only liveTextObservers are registered
      subscribers.publishLiveText('s-1', {} as SqlAgentSessionJournal, 1, () => items)
    }

    const startTurn = async (
      updateId: number,
      messageId: number,
      text: string,
      turnId: number,
      opts2?: { threadId?: number; paneKey?: string; sendInitialDraft?: boolean }
    ) => {
      activeHostTurnId = `host-turn-${turnId}`
      const paneKey = opts2?.paneKey ?? 'p1'
      const routed = await router.routeUpdate(CRED, {
        update_id: updateId,
        message: {
          message_id: messageId,
          ...(opts2?.threadId ? { message_thread_id: opts2.threadId, is_topic_message: true } : {}),
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: Math.floor(nowMs / 1000),
          text
        }
      })
      if (routed.kind !== 'message') {
        throw new Error('expected message')
      }
      await bridge.dispatchInbound(routed)
      setReplyTarget(paneKey, routed.externalId, turnId)
      watchListener?.({
        kind: 'turn-started',
        conversation: { source: 'telegram', externalId: routed.externalId },
        worktreeId: 'ws-scout',
        paneKey,
        at: turnId,
        deliveryId: `tg:${BOT_ID}:500001:${messageId}`
      })
      let draftId: number | undefined
      if (opts2?.sendInitialDraft) {
        const before = fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft').length
        const ackBefore = draftAckCount
        publishLive(`init-${messageId}`, `Working on ${text}`)
        await vi.waitFor(() =>
          expect(
            fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft').length
          ).toBeGreaterThan(before)
        )
        await waitForDraftAck(ackBefore + 1)
        draftId = Number(
          fake.recordedCalls.findLast((c) => c.method === 'sendMessageDraft')!.body.draft_id
        )
      }
      return { routed, draftId }
    }

    return {
      fake,
      bridge,
      router,
      subscribers,
      cancelSpy,
      draftSendSpy,
      holdNextDraftAck,
      waitForDraftAck,
      owedRows,
      emit: (e: ConversationEvent) => watchListener?.(e),
      setReplyTarget,
      publishLive,
      startTurn,
      setSeamAvailable: (available: boolean) => {
        seamAvailable = available
      }
    }
  }

  it('requires explicit Telegram turn ownership before streaming live prose and blocks adopted local turns', async () => {
    const h = await createBridgeHarness()
    const routed = await h.router.routeUpdate(CRED, {
      update_id: 1,
      message: {
        message_id: 10,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'Queued Telegram ask'
      }
    })
    if (routed.kind !== 'message') {
      throw new Error('expected message')
    }
    await h.bridge.dispatchInbound(routed)

    // Unbound slot must NOT install a live-text observer yet.
    expect(h.subscribers.liveTextReaders('s-1')).toBeNull()

    // Adopted (locally-initiated) turn-started must NOT bind or stream prose to Telegram.
    h.emit({
      kind: 'turn-started',
      conversation: { source: 'telegram', externalId: routed.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      at: 999,
      adopted: true
    })
    expect(h.subscribers.liveTextReaders('s-1')).toBeNull()
    h.publishLive('local-1', 'Private Orca desktop prose')
    expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(0)

    // Once Telegram's own turn starts and replyTarget owns it, live prose streams.
    h.setReplyTarget('p1', routed.externalId, 1001)
    h.emit({
      kind: 'turn-started',
      conversation: { source: 'telegram', externalId: routed.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      at: 1001,
      deliveryId: `tg:${BOT_ID}:500001:10`
    })
    expect(h.subscribers.liveTextReaders('s-1')).not.toBeNull()
    h.publishLive('tg-1', 'Telegram prose')
    await vi.waitFor(() =>
      expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(1)
    )
    await h.waitForDraftAck(1)

    // If replyTarget switches away from turn 1001, the observer must not even attempt a draft send.
    const sendsBefore = h.draftSendSpy.mock.calls.length
    h.setReplyTarget('p1', routed.externalId, 2002)
    h.publishLive('other-1', 'Unrelated turn prose')
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(h.draftSendSpy).toHaveBeenCalledTimes(sendsBefore)
    expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(1)
  })

  it('streams activity and prose in a private topic, validates topic/hasSent/turnId on Stop, and delivers final answer', async () => {
    const h = await createBridgeHarness()
    const { routed, draftId } = await h.startTurn(1, 10, 'Check status', 1001, {
      threadId: 77,
      sendInitialDraft: true
    })

    h.emit({
      kind: 'activity',
      conversation: { source: 'telegram', externalId: routed.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      turnId: 1001,
      text: 'Running tests'
    })
    await vi.waitFor(() =>
      expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(2)
    )
    await h.waitForDraftAck(2)
    const releaseDraft = h.holdNextDraftAck()
    h.publishLive('msg-1', 'All **checks** passed.')
    await vi.waitFor(() =>
      expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(3)
    )

    const drafts = h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')
    expect(draftId).toBeGreaterThan(0)
    expect(drafts.every((c) => c.body.draft_id === draftId)).toBe(true)
    expect(drafts.every((c) => c.body.message_thread_id === 77)).toBe(true)
    expect(drafts.every((c) => c.body.can_stop === true)).toBe(true)

    // Native Stop with wrong topic threadId is ignored.
    const wrongTopicStop = await h.router.routeUpdate(CRED, {
      update_id: 2,
      stopped_message_generation: {
        chat: { id: 500001, type: 'private' },
        message_thread_id: 99,
        draft_id: draftId!
      }
    })
    if (wrongTopicStop.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h.bridge.handleDraftStop(wrongTopicStop)
    expect(h.cancelSpy).not.toHaveBeenCalled()

    // Turn ends and delivers final persisted answer cleanly.
    h.owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: 'd-1',
      conversation: { source: 'telegram', externalId: routed.externalId },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-1',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-1',
        outcome: 'answered',
        prose: 'All **checks** passed.',
        tookMs: 1200,
        filledAt: FIXED_NOW_MS
      }
    })
    const finalSent = () =>
      h.fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          c.body.text === 'All <b>checks</b> passed.' &&
          c.body.message_thread_id === 77
      )
    h.emit({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: routed.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      origin: 'delivery',
      turnId: 1001,
      stopReason: 'success',
      at: FIXED_NOW_MS
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    expect(finalSent()).toBe(false)
    releaseDraft()
    await vi.waitFor(() => expect(finalSent()).toBe(true))
    expect(h.subscribers.liveTextReaders('s-1')).toBeNull()
    h.bridge.stopWatching()
  })

  it('uses random non-zero draft IDs across restarts, requires hasSent on Stop, and keeps receipt IDs distinct across restarts / stable on retry', async () => {
    let failFirst = true
    const seenReceipts: string[] = []
    const h1 = await createBridgeHarness({
      cancelImpl: async (_h, _k, receiptId) => {
        seenReceipts.push(receiptId)
        if (failFirst) {
          failFirst = false
          throw new Error('transient seam error')
        }
        return { outcome: 'accepted' }
      }
    })
    const { routed: r0 } = await h1.startTurn(1, 100, 'Run 1', 1001)
    h1.publishLive('m1', 'Draft 1')
    await vi.waitFor(() =>
      expect(h1.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(1)
    )
    await h1.waitForDraftAck(1)
    const draft1 = Number(
      h1.fake.recordedCalls.find((c) => c.method === 'sendMessageDraft')!.body.draft_id
    )
    expect(r0.kind).toBe('message')

    const stop1 = await h1.router.routeUpdate(CRED, {
      update_id: 2,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draft1 }
    })
    if (stop1.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await expect(h1.bridge.handleDraftStop(stop1)).rejects.toThrow('transient seam error')
    await h1.bridge.handleDraftStop(stop1)
    expect(seenReceipts).toHaveLength(2)
    expect(seenReceipts[0]).toBe(seenReceipts[1])
    h1.bridge.stopWatching()

    // Restarted bridge allocates a random draftId, ignores stale old draftId, and uses a distinct receipt.
    const h2 = await createBridgeHarness({
      cancelImpl: async (_h, _k, receiptId) => {
        seenReceipts.push(receiptId)
        return { outcome: 'accepted' }
      }
    })
    const { draftId: draft2 } = await h2.startTurn(3, 101, 'Run 2', 2002, {
      sendInitialDraft: true
    })
    expect(draft2).not.toBe(draft1)

    const staleOldStop = await h2.router.routeUpdate(CRED, {
      update_id: 4,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draft1 }
    })
    if (staleOldStop.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h2.bridge.handleDraftStop(staleOldStop)
    expect(h2.cancelSpy).not.toHaveBeenCalled()

    const stop2 = await h2.router.routeUpdate(CRED, {
      update_id: 5,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draft2! }
    })
    if (stop2.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h2.bridge.handleDraftStop(stop2)
    expect(seenReceipts).toHaveLength(3)
    expect(seenReceipts[2]).not.toBe(seenReceipts[0])
    h2.bridge.stopWatching()
  })

  it('streams Turn B while Turn A waits on outbox retry, and ignores unmatched turn-ended without stopping Turn B', async () => {
    const h = await createBridgeHarness()
    const { routed: msgA, draftId: draftA } = await h.startTurn(10, 50, 'Turn A', 1001, {
      sendInitialDraft: true
    })
    h.owedRows.push({
      account: telegramReplyAccount(BOT_ID),
      deliveryId: 'd-a',
      conversation: { source: 'telegram', externalId: msgA.externalId },
      sessionId: 's-1',
      epoch: 'e-1',
      messageId: 'm-a',
      queued: false,
      fill: {
        answerDeliveryId: 'ans-a',
        outcome: 'answered',
        prose: 'Answer A',
        tookMs: 500,
        filledAt: FIXED_NOW_MS
      }
    })
    h.fake.injectNextError(FAKE_TOKEN, 'sendMessage', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests',
      retryAfterSec: 30
    })
    h.emit({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: msgA.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      origin: 'delivery',
      turnId: 1001,
      stopReason: 'success',
      at: FIXED_NOW_MS + 1000
    })
    await vi.waitFor(() =>
      expect(
        h.fake.recordedCalls.some((c) => c.method === 'sendMessage' && c.body.text === 'Answer A')
      ).toBe(true)
    )

    // Turn B opens while Slot A stays at queue head waiting for retry; Turn B must stream immediately.
    const { routed: msgB, draftId: draftB } = await h.startTurn(11, 51, 'Turn B', 2002, {
      sendInitialDraft: true
    })
    expect(draftB).not.toBe(draftA)

    // Delayed Stop for Turn A must be ignored.
    const staleStopA = await h.router.routeUpdate(CRED, {
      update_id: 12,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draftA! }
    })
    if (staleStopA.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h.bridge.handleDraftStop(staleStopA)
    expect(h.cancelSpy).not.toHaveBeenCalled()

    // Unmatched turn-ended (expired turnId 999 or null) must NOT stop Turn B's draft or Stop index.
    h.emit({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: msgB.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      origin: 'delivery',
      turnId: 999,
      stopReason: 'success',
      at: FIXED_NOW_MS + 2000
    })
    h.emit({
      kind: 'turn-ended',
      conversation: { source: 'telegram', externalId: msgB.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      origin: 'delivery',
      turnId: null,
      stopReason: 'success',
      at: FIXED_NOW_MS + 2100
    })
    h.publishLive('b-after-unmatched', 'Turn B still streaming')
    await vi.waitFor(() =>
      expect(
        h.fake.recordedCalls.some(
          (c) =>
            c.method === 'sendMessageDraft' &&
            c.body.draft_id === draftB &&
            c.body.text === 'Turn B still streaming'
        )
      ).toBe(true)
    )
    h.bridge.stopWatching()
  })

  it('applies bot-wide 429 cooldown to already-open topic streams and falls back to status edits', async () => {
    const h = await createBridgeHarness()
    const { routed: topicA } = await h.startTurn(20, 60, 'Topic A', 1001, {
      threadId: 11,
      paneKey: 'pA',
      sendInitialDraft: true
    })
    const { routed: topicB } = await h.startTurn(21, 61, 'Topic B', 2002, {
      threadId: 22,
      paneKey: 'pB',
      sendInitialDraft: true
    })

    // Topic A hits 429; bot-wide cooldown must stop already-open Topic B from issuing sendMessageDraft.
    h.fake.injectNextError(FAKE_TOKEN, 'sendMessageDraft', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests',
      retryAfterSec: 30
    })
    h.emit({
      kind: 'activity',
      conversation: { source: 'telegram', externalId: topicA.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pA',
      turnId: 1001,
      text: 'Trigger 429 on A'
    })
    // Wait until Topic A's 429 response settles and records the bot-wide backoff (confirmed via fallback edit).
    await vi.waitFor(() => {
      h.emit({
        kind: 'activity',
        conversation: { source: 'telegram', externalId: topicA.externalId },
        worktreeId: 'ws-scout',
        paneKey: 'pA',
        turnId: 1001,
        text: 'Topic A fallback after 429'
      })
      expect(
        h.fake.recordedCalls.some(
          (c) => c.method === 'editMessageText' && c.body.text === 'Topic A fallback after 429'
        )
      ).toBe(true)
    })

    const draftsBeforeB = h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft').length
    h.emit({
      kind: 'activity',
      conversation: { source: 'telegram', externalId: topicB.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pB',
      turnId: 2002,
      text: 'Topic B fallback status'
    })
    await vi.waitFor(() =>
      expect(
        h.fake.recordedCalls.some(
          (c) => c.method === 'editMessageText' && c.body.text === 'Topic B fallback status'
        )
      ).toBe(true)
    )
    expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(
      draftsBeforeB
    )
    h.bridge.stopWatching()
  })

  it('surfaces unconfirmed native Stop notices and keeps native Stop bound if inline Stop fails', async () => {
    let nextCancel: Delivery = { outcome: 'refused', reason: 'agent_not_reachable' }
    const h = await createBridgeHarness({ cancelImpl: async () => nextCancel })
    const { draftId } = await h.startTurn(30, 70, 'Resilient task', 1001, {
      threadId: 88,
      sendInitialDraft: true
    })

    // Inline Stop fails with agent_not_reachable -> native Stop must STAY bound!
    const stopData = stopCallbackDataOf(h.fake)
    const inlineCb = await h.router.routeUpdate(CRED, {
      update_id: 31,
      callback_query: {
        id: 'cb-fail',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopData
      }
    })
    if (inlineCb.kind !== 'callback') {
      throw new Error('expected callback')
    }
    await h.bridge.handleCallback(inlineCb)
    expect(h.cancelSpy).toHaveBeenCalledTimes(1)

    // Subsequent native Stop still works and surfaces notice when refusal/unknown occurs.
    nextCancel = { outcome: 'unknown', reason: 'writer_failed' }
    const nativeStop = await h.router.routeUpdate(CRED, {
      update_id: 32,
      stopped_message_generation: {
        chat: { id: 500001, type: 'private' },
        message_thread_id: 88,
        draft_id: draftId!
      }
    })
    if (nativeStop.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h.bridge.handleDraftStop(nativeStop)
    expect(h.cancelSpy).toHaveBeenCalledTimes(2)
    expect(
      h.fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          c.body.message_thread_id === 88 &&
          String(c.body.text ?? '').includes('may still be running')
      )
    ).toBe(true)
    h.bridge.stopWatching()

    // Unavailable seam also surfaces the unconfirmed stop notice.
    const h2 = await createBridgeHarness()
    const { draftId: d2 } = await h2.startTurn(40, 80, 'No seam task', 2002, {
      sendInitialDraft: true
    })
    h2.setSeamAvailable(false)
    const stopNoSeam = await h2.router.routeUpdate(CRED, {
      update_id: 41,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: d2! }
    })
    if (stopNoSeam.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h2.bridge.handleDraftStop(stopNoSeam)
    expect(
      h2.fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' && String(c.body.text ?? '').includes('may still be running')
      )
    ).toBe(true)
    h2.bridge.stopWatching()
  })

  it('excludes group chats from drafts, ignores unauthorized stops, and cleans up on confirmed inline stop and clearBot', async () => {
    const h = await createBridgeHarness()
    const groupMsg = await h.router.routeUpdate(CRED, {
      update_id: 50,
      message: {
        message_id: 90,
        chat: { id: -100555666, type: 'supergroup', title: 'Eng' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: '@scout_a8f29c10fe_bot check build',
        entities: [{ type: 'mention', offset: 0, length: 21 }]
      }
    })
    if (groupMsg.kind !== 'message') {
      throw new Error('expected group message')
    }
    await h.bridge.dispatchInbound(groupMsg)
    h.emit({
      kind: 'activity',
      conversation: { source: 'telegram', externalId: groupMsg.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'pG',
      turnId: 1,
      text: 'Checking build'
    })
    await vi.waitFor(() =>
      expect(
        h.fake.recordedCalls.some(
          (c) => c.method === 'editMessageText' && c.body.text === 'Checking build'
        )
      ).toBe(true)
    )
    expect(h.fake.recordedCalls.some((c) => c.method === 'sendMessageDraft')).toBe(false)

    // Unauthorized and non-private draft stops are ignored by router.
    expect(
      await h.router.routeUpdate(CRED, {
        update_id: 51,
        stopped_message_generation: { chat: { id: 999999, type: 'private' }, draft_id: 123 }
      })
    ).toEqual({ kind: 'ignore' })
    expect(
      await h.router.routeUpdate(CRED, {
        update_id: 52,
        stopped_message_generation: { chat: { id: -10012345, type: 'supergroup' }, draft_id: 123 }
      })
    ).toEqual({ kind: 'ignore' })

    // Confirmed inline Stop stops draft streaming and releases observers.
    await h.startTurn(53, 91, 'DM 1', 3001)
    expect(h.subscribers.liveTextReaders('s-1')).not.toBeNull()
    const stopCb = await h.router.routeUpdate(CRED, {
      update_id: 54,
      callback_query: {
        id: 'cb-ok',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopCallbackDataOf(h.fake)
      }
    })
    if (stopCb.kind !== 'callback') {
      throw new Error('expected callback')
    }
    await h.bridge.handleCallback(stopCb)
    expect(h.subscribers.liveTextReaders('s-1')).toBeNull()

    // clearBot cleans up an active private topic turn's live-text observer.
    await h.startTurn(55, 92, 'DM 2', 3002, { threadId: 55 })
    expect(h.subscribers.liveTextReaders('s-1')).not.toBeNull()
    h.bridge.clearBot(BOT_ID)
    expect(h.subscribers.liveTextReaders('s-1')).toBeNull()
  })
})
