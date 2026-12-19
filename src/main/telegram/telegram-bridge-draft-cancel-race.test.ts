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
import { cancelConversation } from '../external-conversations/external-conversation-cancel'
import { ConversationChain } from '../external-conversations/external-conversation-chain'
import { conversationId } from '../external-conversations/external-conversation-types'
import {
  STOP_CHAT_WORK_TIMEOUT_MS,
  stopChat,
  type ConversationChat
} from '../external-conversations/external-conversation-chat'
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

describe('Telegram draft Stop host-turnId propagation & delivery provenance', () => {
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
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (servers.length > 0) {
      await servers.pop()!.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('propagates hostTurnId to host.cancel and never cancels a successor turn that starts before host execution', async () => {
    let liveHostTurnId = 'host-turn-a'
    const cancelCalls: { turnId?: string }[] = []
    let releaseCurrentWork: (() => void) | null = null

    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 3 }) } },
      currentWork: vi.fn(
        () =>
          new Promise((resolve) => {
            releaseCurrentWork = () =>
              resolve({
                working: () => true,
                hasActionablePrompt: () => false,
                activeTurnId: () => liveHostTurnId
              })
          })
      ),
      cancel: vi.fn(async (_caller: unknown, params: { turnId?: string }) => {
        cancelCalls.push({ turnId: params.turnId })
        // Host atomically checks turnId on its serialized lane: refuse when successor turn is live.
        const matched = params.turnId === undefined || params.turnId === liveHostTurnId
        return { ok: true as const, value: { turnId: params.turnId, cancelled: matched } }
      })
    }

    // Case 1: Turn A ends and Turn B starts WHILE stopChat awaits currentWork -> stopChat refuses without cancelling B.
    const stopPromise = stopChat(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
      chat as unknown as ConversationChat,
      { sessionId: 's-1' },
      undefined,
      { isCurrent: () => true, hostTurnId: 'host-turn-a' }
    )
    liveHostTurnId = 'host-turn-b'
    releaseCurrentWork!()
    expect(await stopPromise).toEqual({ outcome: 'refused', reason: 'turn_not_running' })
    expect(cancelCalls).toHaveLength(0)

    // Case 2: Turn A is still live during currentWork, but Turn B starts right before host.cancel runs.
    // stopChat MUST pass turnId: 'host-turn-a', so host declines to touch Turn B and stopChat returns turn_not_running.
    liveHostTurnId = 'host-turn-a'
    chat.currentWork.mockImplementationOnce(async () => {
      const snapshotTurn = liveHostTurnId
      // Successor Turn B replaces Turn A right after currentWork returns, before host.cancel executes.
      liveHostTurnId = 'host-turn-b'
      return {
        working: () => true,
        hasActionablePrompt: () => false,
        activeTurnId: () => snapshotTurn
      }
    })
    chat.currentWork.mockImplementationOnce(async () => ({
      working: () => true,
      hasActionablePrompt: () => false,
      activeTurnId: () => liveHostTurnId
    }))
    const abort = new AbortController()
    const chain = new ConversationChain(abort.signal)
    const key = { source: 'telegram' as const, externalId: 'telegram:100001001:500001:dm' }
    const cancelRes = await cancelConversation(
      {
        chat: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
          current: () => chat as unknown as ConversationChat,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
          ensure: async () => chat as unknown as ConversationChat,
          onChanged: () => () => {}
        }
      },
      {
        chain,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ExternalConversationLinkStore test double
        store: {
          getRepos: () => [],
          getFolderWorkspaces: () => [{ id: 'ws-scout', path: '/tmp/ws', name: 'scout' }],
          getAllWorktreeMeta: () => ({
            'ws-scout': {
              externalConversations: [
                {
                  source: 'telegram',
                  externalId: key.externalId,
                  sessionId: 's-1',
                  paneKey: 'p1',
                  agent: 'codex',
                  createdAt: 1,
                  updatedAt: 1
                }
              ]
            }
          })
        } as never
      },
      key,
      abort.signal,
      () => true,
      { bound: true, hostTurnId: 'host-turn-a' }
    )
    expect(cancelCalls).toEqual([{ turnId: 'host-turn-a' }])
    expect(cancelRes).toEqual({ outcome: 'refused', reason: 'turn_not_running' })
  })

  it('does not let an earlier turn activity claim a newly opened unbound slot without matching delivery provenance', async () => {
    const fake = new FakeTelegramServer()
    servers.push(fake)
    const baseUrl = await fake.start()
    fake.registerBot(FAKE_TOKEN, {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: 'Scout',
      username: 'scout_a8f29c10fe_bot'
    })
    const dir = mkdtempSync(join(tmpdir(), 'telegram-draft-provenance-'))
    dirs.push(dir)
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    stateStores.push(stateStore)
    const client = new TelegramBotApiClient({ token: FAKE_TOKEN, apiBaseUrl: baseUrl })
    const bot = makeBot()
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => FIXED_NOW_MS
    })
    const subscribers = new AgentSessionSubscribers()
    let watchListener: ((e: ConversationEvent | ConversationSnapshot) => void) | null = null
    let releaseSendB: (() => void) | null = null
    const cancelSpy = vi.fn(
      async (
        _host: ExternalConversationHost,
        _key: { source: 'telegram'; externalId: string },
        _receiptId: string,
        _turnId?: number,
        _hostTurnId?: string
      ): Promise<Delivery> => ({ outcome: 'accepted' })
    )
    const replyTargets = new Map<string, ReplyTarget | null>()
    const seamStub: Pick<
      ExternalConversationSeam,
      'watch' | 'send' | 'start' | 'cancel' | 'linkedChat' | 'replyTarget' | 'turnAnswerDeliveryId'
    > & { receipts: { known: () => boolean } } = {
      receipts: { known: () => false },
      watch: (_h, cb) => {
        watchListener = cb
        return () => {
          watchListener = null
        }
      },
      linkedChat: () => ({ sessionId: 's-1', worktreeId: 'ws-scout' }),
      replyTarget: (paneKey) => replyTargets.get(paneKey) ?? null,
      turnAnswerDeliveryId: () => `tg:${BOT_ID}:500001:50`,
      start: async (_h, key) => ({ conversation: key, initial: { outcome: 'accepted' as const } }),
      send: () =>
        new Promise((resolve) => {
          releaseSendB = () => resolve({ outcome: 'accepted' as const })
        }),
      cancel: cancelSpy
    }
    const chatStub = {
      observeLiveText: subscribers.observeLiveText,
      publishedWork: () => ({ activeTurn: { turnId: 'host-turn-a' } }),
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } }
    }
    const host: ExternalConversationHost = {
      chat: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposing observeLiveText & publishedWork
        current: () => chatStub as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposing observeLiveText & publishedWork
        ensure: async () => chatStub as never,
        onChanged: () => () => {}
      }
    }
    const bridge = new TelegramBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double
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

    const emit = (e: ConversationEvent) => watchListener?.(e)

    // Turn A (delivery 50) is still running after its slot expired; follow-up B (delivery 51) opens an unbound slot while send is pending.
    const msgB = await router.routeUpdate(CRED, {
      update_id: 1,
      message: {
        message_id: 51,
        chat: { id: 500001, type: 'private' },
        from: { id: 500001, is_bot: false, first_name: 'Maya' },
        date: Math.floor(FIXED_NOW_MS / 1000),
        text: 'Follow-up B'
      }
    })
    if (msgB.kind !== 'message') {
      throw new Error('expected message')
    }
    replyTargets.set('p1', {
      key: { source: 'telegram', externalId: msgB.externalId },
      turnId: 1001,
      worktreeId: 'ws-scout',
      place: 'DM'
    })
    const dispatchB = bridge.dispatchInbound(msgB)
    await vi.waitFor(() => expect(releaseSendB).not.toBeNull())

    // Activity and live prose from earlier Turn A (turnId 1001, delivery 50) arrive while Slot B (delivery 51) is unbound.
    emit({
      kind: 'activity',
      conversation: { source: 'telegram', externalId: msgB.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      turnId: 1001,
      text: 'Earlier turn A tool step'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal unused when only liveTextObservers are registered
    subscribers.publishLiveText('s-1', {} as SqlAgentSessionJournal, 1, () => [
      makeAssistantLiveItem('a-prose', 'Earlier turn A prose')
    ])

    // Slot B must NOT attach live-text observer or send any draft preview / native Stop for earlier Turn A!
    expect(subscribers.liveTextReaders('s-1')).toBeNull()
    expect(fake.recordedCalls.filter((c) => c.method === 'sendMessageDraft')).toHaveLength(0)

    // Even a turn-started for Turn A (delivery 50) must NOT bind Slot B (delivery 51).
    emit({
      kind: 'turn-started',
      conversation: { source: 'telegram', externalId: msgB.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      at: 1001,
      deliveryId: `tg:${BOT_ID}:500001:50`
    })
    expect(subscribers.liveTextReaders('s-1')).toBeNull()

    // Once B is admitted and B's own turn-started (delivery 51) arrives, Slot B binds and streams Turn B.
    releaseSendB!()
    await dispatchB
    replyTargets.set('p1', {
      key: { source: 'telegram', externalId: msgB.externalId },
      turnId: 2002,
      worktreeId: 'ws-scout',
      place: 'DM'
    })
    emit({
      kind: 'turn-started',
      conversation: { source: 'telegram', externalId: msgB.externalId },
      worktreeId: 'ws-scout',
      paneKey: 'p1',
      at: 2002,
      deliveryId: `tg:${BOT_ID}:500001:51`
    })
    expect(subscribers.liveTextReaders('s-1')).not.toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal unused when only liveTextObservers are registered
    subscribers.publishLiveText('s-1', {} as SqlAgentSessionJournal, 1, () => [
      makeAssistantLiveItem('b-prose', 'Turn B prose')
    ])
    await vi.waitFor(() =>
      expect(
        fake.recordedCalls.some(
          (c) => c.method === 'sendMessageDraft' && c.body.text === 'Turn B prose'
        )
      ).toBe(true)
    )
  })

  it('refuses a bound Stop without a hostTurnId without aborting queued follow-ups', async () => {
    const abort = new AbortController()
    const chain = new ConversationChain(abort.signal)
    const key = { source: 'telegram' as const, externalId: 'telegram:100001001:500001:dm' }
    const id = conversationId(key)
    let releaseHead: (() => void) | null = null
    const head = chain.enqueue(id, async (signal) => {
      await new Promise<void>((resolve) => {
        releaseHead = resolve
      })
      return signal.aborted
        ? { outcome: 'refused' as const, reason: 'conversation_cancelled' as const }
        : { outcome: 'accepted' as const }
    })
    await vi.waitFor(() => expect(releaseHead).not.toBeNull())
    const followUp = vi.fn(async (signal: AbortSignal) =>
      signal.aborted
        ? { outcome: 'refused' as const, reason: 'conversation_cancelled' as const }
        : { outcome: 'accepted' as const }
    )
    const queued = chain.enqueue(id, followUp)
    const cancelLane = vi.spyOn(chain, 'cancel')
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      currentWork: async () => ({
        working: () => true,
        hasActionablePrompt: () => false,
        activeTurnId: () => null
      }),
      cancel: vi.fn()
    }
    const cancelRes = await cancelConversation(
      {
        chat: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
          current: () => chat as unknown as ConversationChat,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
          ensure: async () => chat as unknown as ConversationChat,
          onChanged: () => () => {}
        }
      },
      {
        chain,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ExternalConversationLinkStore test double
        store: {
          getRepos: () => [],
          getFolderWorkspaces: () => [{ id: 'ws-scout', path: '/tmp/ws', name: 'scout' }],
          getAllWorktreeMeta: () => ({
            'ws-scout': {
              externalConversations: [
                {
                  source: 'telegram',
                  externalId: key.externalId,
                  sessionId: 's-1',
                  paneKey: 'p1',
                  agent: 'codex',
                  createdAt: 1,
                  updatedAt: 1
                }
              ]
            }
          })
        } as never
      },
      key,
      abort.signal,
      () => true,
      { bound: true }
    )
    expect(cancelRes).toEqual({ outcome: 'refused', reason: 'turn_not_running' })
    expect(cancelLane).not.toHaveBeenCalled()
    releaseHead!()
    expect(await head).toEqual({ outcome: 'accepted' })
    expect(await queued).toEqual({ outcome: 'accepted' })
    expect(followUp).toHaveBeenCalledTimes(1)
  })

  it('rejects stopChat when currentWork stalls and the Stop aborts or its deadline fires', async () => {
    const currentWork = () => new Promise<never>(() => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
    const chat = { currentWork } as unknown as ConversationChat
    const controller = new AbortController()
    const aborted = stopChat(chat, { sessionId: 's-1' }, controller.signal, {
      isCurrent: () => true,
      hostTurnId: 'host-turn-a'
    })
    const abortedAssertion = expect(aborted).rejects.toThrow(/abort/i)
    controller.abort()
    await abortedAssertion

    vi.useFakeTimers()
    const timedOut = stopChat(chat, { sessionId: 's-1' }, undefined, {
      isCurrent: () => true,
      hostTurnId: 'host-turn-a'
    })
    const timedOutAssertion = expect(timedOut).rejects.toThrow(/timed out/i)
    await vi.advanceTimersByTimeAsync(STOP_CHAT_WORK_TIMEOUT_MS)
    await timedOutAssertion
  })

  it('resolves a bound numeric Stop to the current host turn and rejects stale turns', async () => {
    let liveHostTurnId = 'host-turn-a'
    const cancelCalls: (string | undefined)[] = []
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      currentWork: async () => ({
        working: () => true,
        hasActionablePrompt: () => false,
        activeTurnId: () => liveHostTurnId
      }),
      cancel: vi.fn(async (_caller: unknown, params: { turnId?: string }) => {
        cancelCalls.push(params.turnId)
        return { ok: true as const, value: { turnId: params.turnId, cancelled: true } }
      })
    }
    const abort = new AbortController()
    const key = { source: 'telegram' as const, externalId: 'telegram:100001001:500001:dm' }
    const seam = {
      chain: new ConversationChain(abort.signal),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ExternalConversationLinkStore test double
      store: {
        getRepos: () => [],
        getFolderWorkspaces: () => [{ id: 'ws-scout', path: '/tmp/ws', name: 'scout' }],
        getAllWorktreeMeta: () => ({
          'ws-scout': {
            externalConversations: [
              {
                source: 'telegram',
                externalId: key.externalId,
                sessionId: 's-1',
                paneKey: 'p1',
                agent: 'codex',
                createdAt: 1,
                updatedAt: 1
              }
            ]
          }
        })
      } as never
    }
    const host = {
      chat: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
        current: () => chat as unknown as ConversationChat,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
        ensure: async () => chat as unknown as ConversationChat,
        onChanged: () => () => {}
      }
    }
    expect(
      await cancelConversation(host, seam, key, abort.signal, () => true, { bound: true })
    ).toEqual({ outcome: 'accepted' })
    expect(cancelCalls).toEqual(['host-turn-a'])
    liveHostTurnId = 'host-turn-b'
    expect(
      await cancelConversation(host, seam, key, abort.signal, () => false, { bound: true })
    ).toEqual({ outcome: 'refused', reason: 'turn_not_running' })
    expect(cancelCalls).toEqual(['host-turn-a'])
  })

  it('keeps inline conversation-wide Stop authority independent of the published host turn', async () => {
    const cancel = vi.fn(async (_caller: unknown, _params: { turnId?: string }) => ({
      ok: true as const,
      value: { cancelled: true }
    }))
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      currentWork: async () => ({
        working: () => true,
        hasActionablePrompt: () => false,
        activeTurnId: () => 'host-turn-a'
      }),
      cancel
    }
    const abort = new AbortController()
    const chain = new ConversationChain(abort.signal)
    const key = { source: 'telegram' as const, externalId: 'telegram:100001001:500001:dm' }
    const cancelLane = vi.spyOn(chain, 'cancel')
    const result = await cancelConversation(
      {
        chat: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
          current: () => chat as unknown as ConversationChat,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
          ensure: async () => chat as unknown as ConversationChat,
          onChanged: () => () => {}
        }
      },
      {
        chain,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ExternalConversationLinkStore test double
        store: {
          getRepos: () => [],
          getFolderWorkspaces: () => [{ id: 'ws-scout', path: '/tmp/ws', name: 'scout' }],
          getAllWorktreeMeta: () => ({
            'ws-scout': {
              externalConversations: [
                {
                  source: 'telegram',
                  externalId: key.externalId,
                  sessionId: 's-1',
                  paneKey: 'p1',
                  agent: 'codex',
                  createdAt: 1,
                  updatedAt: 1
                }
              ]
            }
          })
        } as never
      },
      key,
      abort.signal,
      () => true,
      { bound: true, wide: true }
    )
    expect(result).toEqual({ outcome: 'accepted' })
    expect(cancelLane).toHaveBeenCalledWith(conversationId(key), 'conversation_cancelled')
    expect(cancel).toHaveBeenCalledOnce()
    expect(cancel.mock.calls[0]?.[1]).not.toHaveProperty('turnId')
  })

  it('reports an unconfirmed Stop when the post-cancel work lookup stalls', async () => {
    vi.useFakeTimers()
    let reads = 0
    const cancel = vi.fn(async () => ({ ok: true as const, value: { cancelled: false } }))
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      currentWork: vi.fn(() => {
        reads += 1
        return reads === 1
          ? Promise.resolve({
              working: () => true,
              hasActionablePrompt: () => false,
              activeTurnId: () => 'host-turn-a'
            })
          : new Promise<never>(() => {})
      }),
      cancel
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
    const conversationChat = chat as unknown as ConversationChat
    const pending = stopChat(conversationChat, { sessionId: 's-1' }, undefined, {
      isCurrent: () => true,
      hostTurnId: 'host-turn-a'
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(STOP_CHAT_WORK_TIMEOUT_MS)
    expect(await pending).toEqual({ outcome: 'unknown', reason: 'writer_failed' })
  })

  it('refuses a bound stopChat without a live or named host turn instead of a session Stop', async () => {
    const cancel = vi.fn(async () => ({ ok: true as const, value: { cancelled: true } }))
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      currentWork: async () => ({
        working: () => true,
        hasActionablePrompt: () => false,
        activeTurnId: () => null
      }),
      cancel
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow ConversationChat test double
    const conversationChat = chat as unknown as ConversationChat
    const res = await stopChat(conversationChat, { sessionId: 's-1' }, undefined, {
      isCurrent: () => true
    })
    expect(res).toEqual({ outcome: 'refused', reason: 'turn_not_running' })
    expect(cancel).not.toHaveBeenCalled()
  })
})
