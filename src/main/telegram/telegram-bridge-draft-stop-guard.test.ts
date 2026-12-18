import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BotSchema, type Bot } from '../../shared/bot-types'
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
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import type { TelegramBotCredential } from './telegram-credential-store'
import { TelegramRecentContext } from './telegram-recent-context'
import { TelegramRouter } from './telegram-router'
import { TelegramStateStore } from './telegram-state-store'
import { cancelTelegramStop } from './telegram-stop-turn'

const BOT_ID = '100001001'
const FAKE_TOKEN = [BOT_ID, `TEST_ONLY_scout_${'a'.repeat(20)}`].join(':')
const FIXED_NOW_MS = 1_700_000_100_000
type CancelSeamFn = (
  host: ExternalConversationHost,
  key: { source: 'telegram'; externalId: string },
  receiptId: string,
  turnId?: number,
  hostTurnId?: string,
  wide?: boolean
) => Promise<Delivery>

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

function liveItem(itemId: string, text: string): AgentJournalRenderItem {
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

describe('Telegram draft Stop guards', () => {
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

  async function createHarness(cancelImpl?: CancelSeamFn) {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-draft-guard-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    stateStores.push(stateStore)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    let draftAckCount = 0
    let draftGate: { promise: Promise<void>; release: () => void } | null = null
    const originalDraftSend = client.sendMessageDraftWithHtmlFallback.bind(client)
    const draftSendSpy = vi.spyOn(client, 'sendMessageDraftWithHtmlFallback')
    draftSendSpy.mockImplementation((params) => {
      const gate = draftGate
      draftGate = null
      return originalDraftSend(params).then(async (ok) => {
        if (gate) {
          await gate.promise
        }
        draftAckCount += 1
        return ok
      })
    })
    const holdNextDraftAck = () => {
      let release = (): void => {}
      const promise = new Promise<void>((resolve) => {
        release = resolve
      })
      draftGate = { promise, release }
      return () => release()
    }
    const waitForDraftAck = async (count: number) => {
      await vi.waitFor(() => expect(draftAckCount).toBeGreaterThanOrEqual(count))
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    const bot = makeBot()
    const replyTargets = new Map<string, ReplyTarget | null>()
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => FIXED_NOW_MS
    })
    const subscribers = new AgentSessionSubscribers()
    const linked = new Set<string>()
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    const defaultCancel: CancelSeamFn = async () => ({ outcome: 'accepted' as const })
    const cancelSpy = vi.fn(cancelImpl ?? defaultCancel)
    const seamStub = {
      receipts: { known: () => false },
      watch: (_h: unknown, cb: (e: ConversationEvent | ConversationSnapshot) => void) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 's-1', worktreeId: 'ws-scout' } : null,
      replyTarget: (paneKey: string) => replyTargets.get(paneKey) ?? null,
      start: async (_h: unknown, key: { source: 'telegram'; externalId: string }) => {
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
      seam: () => seamStub as unknown as ExternalConversationSeam,
      host: () => host,
      stateStore,
      getClient: (id) => (id === BOT_ID ? client : null),
      listConnectedBotIds: () => [BOT_ID],
      getBotForTelegramId: () => bot,
      now: () => FIXED_NOW_MS,
      draftThrottleMs: 0,
      statusThrottleMs: 0
    })
    bridges.push(bridge)

    const setReplyTarget = (paneKey: string, externalId: string, turnId: number | null) => {
      replyTargets.set(
        paneKey,
        turnId === null
          ? null
          : { key: { source: 'telegram', externalId }, turnId, worktreeId: 'ws-scout', place: 'DM' }
      )
    }
    const publishLive = (itemId: string, text: string) => {
      const items = [liveItem(itemId, text)]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal unused when only liveTextObservers are registered
      subscribers.publishLiveText('s-1', {} as SqlAgentSessionJournal, 1, () => items)
    }
    const startTurn = async (
      updateId: number,
      messageId: number,
      text: string,
      turnId: number,
      sendInitialDraft = false
    ) => {
      activeHostTurnId = `host-turn-${turnId}`
      const routed = await router.routeUpdate(CRED, {
        update_id: updateId,
        message: {
          message_id: messageId,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' },
          date: Math.floor(FIXED_NOW_MS / 1000),
          text
        }
      })
      if (routed.kind !== 'message') {
        throw new Error('expected message')
      }
      await bridge.dispatchInbound(routed)
      setReplyTarget('p1', routed.externalId, turnId)
      watchListener?.({
        kind: 'turn-started',
        conversation: { source: 'telegram', externalId: routed.externalId },
        worktreeId: 'ws-scout',
        paneKey: 'p1',
        at: turnId,
        deliveryId: `tg:${BOT_ID}:500001:${messageId}`
      })
      if (sendInitialDraft) {
        const ackBefore = draftAckCount
        publishLive(`init-${messageId}`, `Working on ${text}`)
        await vi.waitFor(() =>
          expect(
            fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft').length
          ).toBeGreaterThan(0)
        )
        await waitForDraftAck(ackBefore + 1)
      }
      return { routed }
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
      setReplyTarget,
      setActiveHostTurnId: (id: string | null) => {
        activeHostTurnId = id
      },
      publishLive,
      startTurn,
      emit: (e: ConversationEvent) => watchListener?.(e)
    }
  }

  it('keeps inline Stop on the legacy conversation-wide seam path without host-turn promotion', async () => {
    const cancel = vi.fn<CancelSeamFn>(async () => ({ outcome: 'accepted' as const }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double for helper routing
    const seam = {
      cancel,
      queued: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host double only publishes an active turn
    const host = {
      chat: {
        current: () => ({ publishedWork: () => ({ activeTurn: { turnId: 'host-turn-a' } }) })
      }
    } as unknown as ExternalConversationHost
    const key = { source: 'telegram' as const, externalId: 'telegram:100001001:500001:dm' }
    await cancelTelegramStop(seam, () => host, key, 'receipt-a', 1001)
    await cancelTelegramStop(seam, () => host, key, 'receipt-b')
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(cancel.mock.calls[0]?.[3]).toBe(1001)
    expect(cancel.mock.calls[0]?.[5]).toBe(true)
    expect(cancel.mock.calls[1]?.[3]).toBeUndefined()
    expect(cancel.mock.calls[1]?.[5]).toBe(true)
  })

  it('ignores native Stop before the first draft acknowledgement succeeds', async () => {
    const h = await createHarness()
    await h.startTurn(60, 95, 'Held draft', 4001)
    const release = h.holdNextDraftAck()
    h.publishLive('held-1', 'Held draft text')
    await vi.waitFor(() =>
      expect(h.fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(1)
    )
    const draftId = Number(
      h.fake.recordedCalls.find((c) => c.method === 'sendMessageDraft')!.body.draft_id
    )
    const stop = await h.router.routeUpdate(CRED, {
      update_id: 61,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draftId }
    })
    if (stop.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h.bridge.handleDraftStop(stop)
    expect(h.cancelSpy).not.toHaveBeenCalled()

    release()
    await h.waitForDraftAck(1)
    await h.bridge.handleDraftStop(stop)
    expect(h.cancelSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps Turn B live when a pending inline Stop for Turn A settles', async () => {
    let resolveCancel: ((delivery: Delivery) => void) | null = null
    let cancelCalls = 0
    const h = await createHarness(() => {
      cancelCalls += 1
      return cancelCalls === 1
        ? new Promise<Delivery>((resolve) => {
            resolveCancel = resolve
          })
        : Promise.resolve({ outcome: 'accepted' as const })
    })
    const { routed } = await h.startTurn(70, 96, 'Turn A', 5001, true)
    const inlineCb = await h.router.routeUpdate(CRED, {
      update_id: 71,
      callback_query: {
        id: 'cb-turn-a',
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        data: stopCallbackDataOf(h.fake)
      }
    })
    if (inlineCb.kind !== 'callback') {
      throw new Error('expected callback')
    }
    const handling = h.bridge.handleCallback(inlineCb)
    await vi.waitFor(() => expect(h.cancelSpy).toHaveBeenCalledTimes(1))

    h.setActiveHostTurnId('host-turn-6002')
    h.setReplyTarget('p1', routed.externalId, 6002)
    h.emit({
      kind: 'turn-started',
      conversation: { source: 'telegram', externalId: routed.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      at: 6002,
      deliveryId: `tg:${BOT_ID}:500001:96`
    })
    resolveCancel!({ outcome: 'accepted' })
    await handling
    expect(h.subscribers.liveTextReaders('s-1')).not.toBeNull()
    h.publishLive('b-1', 'Turn B prose')
    await vi.waitFor(() =>
      expect(
        h.fake.recordedCalls.some(
          (c) => c.method === 'sendMessageDraft' && c.body.text === 'Turn B prose'
        )
      ).toBe(true)
    )
    const draftB = Number(
      h.fake.recordedCalls.findLast(
        (c) => c.method === 'sendMessageDraft' && c.body.text === 'Turn B prose'
      )!.body.draft_id
    )
    const stopB = await h.router.routeUpdate(CRED, {
      update_id: 72,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draftB }
    })
    if (stopB.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h.bridge.handleDraftStop(stopB)
    expect(h.cancelSpy).toHaveBeenCalledTimes(2)
    expect(h.cancelSpy.mock.calls[1]?.[3]).toBe(6002)
    expect(h.cancelSpy.mock.calls[1]?.[4]).toBe('host-turn-6002')
  })

  it('keeps the native draft Stop recoverable when cancellation is refused or unconfirmed', async () => {
    let attempts = 0
    const h = await createHarness(async () => {
      attempts += 1
      if (attempts === 1) {
        return { outcome: 'refused', reason: 'agent_not_reachable' }
      }
      return attempts === 2
        ? { outcome: 'unknown', reason: 'writer_failed' }
        : { outcome: 'accepted' }
    })
    await h.startTurn(80, 97, 'Retryable run', 7001, true)
    const draftId = Number(
      h.fake.recordedCalls.findLast((c) => c.method === 'sendMessageDraft')!.body.draft_id
    )
    const stop = await h.router.routeUpdate(CRED, {
      update_id: 81,
      stopped_message_generation: { chat: { id: 500001, type: 'private' }, draft_id: draftId }
    })
    if (stop.kind !== 'draft-stop') {
      throw new Error('expected draft-stop')
    }
    await h.bridge.handleDraftStop(stop)
    expect(h.cancelSpy).toHaveBeenCalledTimes(1)
    expect(h.subscribers.liveTextReaders('s-1')).not.toBeNull()
    expect(
      h.fake.recordedCalls.some(
        (c) =>
          c.method === 'sendMessage' && String(c.body.text ?? '').includes('may still be running')
      )
    ).toBe(true)

    await h.bridge.handleDraftStop(stop)
    expect(h.cancelSpy).toHaveBeenCalledTimes(2)
    expect(h.cancelSpy.mock.calls[1]?.[2]).not.toBe(h.cancelSpy.mock.calls[0]?.[2])
    expect(h.subscribers.liveTextReaders('s-1')).not.toBeNull()

    await h.bridge.handleDraftStop(stop)
    expect(h.cancelSpy).toHaveBeenCalledTimes(3)
    expect(h.cancelSpy.mock.calls[2]?.[2]).not.toBe(h.cancelSpy.mock.calls[1]?.[2])
    expect(h.subscribers.liveTextReaders('s-1')).toBeNull()
  })
})
