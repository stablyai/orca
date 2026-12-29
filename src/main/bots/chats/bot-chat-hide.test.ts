import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '#shared/bot-types'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { withBotHiddenChat, withoutBotHiddenChats } from '#shared/bots/chats/bot-hidden-chats'
import type { BotChatHostTree } from '#shared/bots/chat-tree/bot-chat-tree-model'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_CHATS_SET_HIDDEN_METHOD } from '../../runtime/rpc/methods/bots/chats/chats-hide'
import { listBotChats } from '../../runtime/rpc/methods/bots/chats/chat-list'
import { botChatMailReachNow } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { botChatTreeForViewer } from '../chat-tree/bot-chat-tree-viewer'
import {
  applyHiddenMarksToBotChatTree,
  resurfaceHiddenBotChatForDispatch,
  resurfaceHiddenBotChatForPane,
  resurfaceHiddenBotChatForSession,
  resurfaceHiddenBotChats
} from './bot-chat-hide'
import {
  asRuntime,
  asStub,
  botLoc,
  HOME,
  makeBot,
  TASK_CHAT
} from './bot-finished-chat-close.test-fixture'

function makeConversation(sessionId: string, title: string | null = null): AgentSessionRecord {
  const loc = botLoc()
  return asStub<AgentSessionRecord>({
    schemaVersion: 2,
    sessionId,
    provider: 'claude',
    conversationName: title ?? undefined,
    location: loc,
    providerHandleChain: [],
    createdAt: 1_000,
    updatedAt: 1_000,
    lastTurn: {
      state: 'settled',
      at: 1_000,
      prompt: 'Check status',
      reply: 'All quiet'
    },
    lease: {
      sessionId,
      runtimeKind: 'desktop-main',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 60_000,
      lastRenewedAt: 1_000,
      handoffOperationId: null,
      claimKeyId: 'k1',
      claimStatus: 'live',
      unreconciled: false,
      deathEvidence: null
    }
  })
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('bot chat hide and auto-resurface', () => {
  let db: OrchestrationDb | undefined
  let tmpDir: string | undefined

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    db?.close()
    void (tmpDir && rmSync(tmpDir, { recursive: true, force: true }))
    db = tmpDir = undefined
  })

  function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), 'orca-hide-chat-'))
    const d = (db = new OrchestrationDb(join(tmpDir, 'orchestration.db')))
    const recordsList = [
      makeConversation(HOME, 'Home Chat'),
      makeConversation(TASK_CHAT, 'Release monitor')
    ]
    const visibleTabs = new Map<string, string>([
      [HOME, `tab-${HOME}`],
      [TASK_CHAT, `tab-${TASK_CHAT}`]
    ])
    const statusBySession = new Map<
      string,
      { status: 'idle' | 'working' | 'attention'; awaitsAnswer?: boolean }
    >()
    const fakeHost = asStub<StructuredAgentSessionHost>({
      deps: {
        store: {
          listConversations: () => recordsList,
          listConversationsInWorkspace: () => recordsList,
          getConversation: (id: string) => recordsList.find((r) => r.sessionId === id),
          getVisibleSessionTabIndex: () => visibleTabs,
          isSessionTabVisible: (id: string) => visibleTabs.has(id)
        }
      },
      hasSession: (id: string) => recordsList.some((r) => r.sessionId === id),
      readStatusSummary: (id: string) => statusBySession.get(id) ?? null
    })
    setStructuredAgentSessionHost(fakeHost)

    let bot: Bot = makeBot(HOME)
    const notifyBotsChanged = vi.fn()
    const statusSnapshot: {
      paneKey: string
      state: 'working' | 'blocked' | 'waiting' | 'done'
      stateStartedAt?: number
    }[] = []

    const records = {
      list: () => [bot],
      assertEnabled: () => {},
      setHiddenChat: async (_botId: string, chatId: string, hiddenAt: number | null) => {
        const nextHidden = withBotHiddenChat(bot.hiddenChats, chatId, hiddenAt)
        const { hiddenChats: _prev, ...rest } = bot
        bot = { ...rest, ...(nextHidden ? { hiddenChats: nextHidden } : {}) }
        return true
      },
      clearHiddenChats: async (_botId: string, chatIds: readonly string[]) => {
        const { changed, next } = withoutBotHiddenChats(bot.hiddenChats, chatIds)
        if (!changed) {
          return false
        }
        const { hiddenChats: _prev, ...rest } = bot
        bot = { ...rest, ...(next ? { hiddenChats: next } : {}) }
        return true
      }
    }

    const runtime = asRuntime({
      parts: {
        bots: {
          lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
          records,
          notifyBotsChanged,
          botChatTreeIndex: null
        },
        host: {
          getAgentStatusSnapshotFn: () => statusSnapshot
        },
        orchestration: {
          getExistingOrchestrationDb: () => d,
          getOrchestrationDb: () => d
        },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      }
    })

    const setHidden = async (chatIds: string[], hidden: boolean) =>
      BOT_CHATS_SET_HIDDEN_METHOD.handler(
        { botId: bot.id, chatIds, hidden },
        asStub<RpcContext>({ runtime })
      )

    return {
      d,
      fakeHost,
      runtime,
      notifyBotsChanged,
      statusSnapshot,
      getBot: () => bot,
      setHidden
    }
  }

  it('hides and unhides an idle side chat while keeping it live and reachable for mail', async () => {
    const { d, fakeHost, runtime, notifyBotsChanged, getBot, setHidden } = setup()

    // Home Chat cannot be hidden.
    const homeResult = await setHidden([HOME], true)
    expect(homeResult.chats).toEqual([
      { chatId: HOME, title: 'Home Chat', status: 'refused', reason: 'It is a Home Chat.' }
    ])

    // Hiding an idle side chat succeeds and persists in BotSchema.
    const hiddenResult = await setHidden([TASK_CHAT], true)
    expect(hiddenResult.chats).toEqual([
      { chatId: TASK_CHAT, title: 'Release monitor', status: 'hidden' }
    ])
    expect(getBot().hiddenChats?.[TASK_CHAT]).toBeTypeOf('number')
    expect(BotSchema.parse(getBot()).hiddenChats?.[TASK_CHAT]).toBe(
      getBot().hiddenChats?.[TASK_CHAT]
    )
    expect(notifyBotsChanged).toHaveBeenCalledWith({ botIds: [getBot().id], kinds: ['chats'] })

    // Unlike Close, the hidden chat stays live, tabbed, and reachable for orchestration mail.
    expect(fakeHost.hasSession(TASK_CHAT)).toBe(true)
    expect(fakeHost.deps.store.isSessionTabVisible(TASK_CHAT)).toBe(true)
    expect(botChatMailReachNow(runtime, getBot(), TASK_CHAT)).toMatchObject({
      kind: 'reachable',
      sessionId: TASK_CHAT
    })
    const listed = listBotChats(
      readAgentSessionRecordStore(),
      d,
      getBot(),
      null,
      runtime.parts.bots.lookAround
    )
    const row = listed.find((entry) => entry.id === TASK_CHAT)
    expect(row).toMatchObject({ id: TASK_CHAT, closed: false, hidden: true })

    // Unhiding clears the persisted mark idempotently.
    expect((await setHidden([TASK_CHAT], false)).chats).toEqual([
      { chatId: TASK_CHAT, title: 'Release monitor', status: 'shown' }
    ])
    expect(getBot().hiddenChats).toBeUndefined()
    expect((await setHidden([TASK_CHAT], false)).chats).toEqual([
      { chatId: TASK_CHAT, title: 'Release monitor', status: 'already-shown' }
    ])
  })

  it('refuses hiding a chat while it is actively working', async () => {
    const { statusSnapshot, setHidden, getBot } = setup()
    statusSnapshot.push({ paneKey: chatPaneKey(TASK_CHAT), state: 'working' })

    const res = await setHidden([TASK_CHAT], true)
    expect(res.chats).toEqual([
      {
        chatId: TASK_CHAT,
        title: 'Release monitor',
        status: 'refused',
        reason: 'Wait until this chat is idle to hide it.'
      }
    ])
    expect(getBot().hiddenChats).toBeUndefined()
  })

  it('auto-resurfaces a hidden chat on message admission, active pane phase, worker dispatch, and Needs you item', async () => {
    const { d, runtime, getBot, setHidden } = setup()

    // 1. New message admitted (user, connector, automation, or orchestration mail)
    await setHidden([TASK_CHAT], true)
    expect(getBot().hiddenChats?.[TASK_CHAT]).toBeDefined()
    resurfaceHiddenBotChatForSession(runtime.parts.bots, TASK_CHAT)
    await flushMicrotasks()
    expect(getBot().hiddenChats).toBeUndefined()

    // 2. Chat pane enters working or Needs you
    await setHidden([TASK_CHAT], true)
    resurfaceHiddenBotChatForPane(runtime.parts.bots, chatPaneKey(TASK_CHAT))
    await flushMicrotasks()
    expect(getBot().hiddenChats).toBeUndefined()

    // 3. Worker dispatch created/updated/settled by the hidden chat
    await setHidden([TASK_CHAT], true)
    const run = d.runs.createRun({
      objective: 'Background check',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const task = d.tasks.createTask({ runId: run.id, spec: 'Background worker' })
    const dispatch = d.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker_1',
      creator: { kind: 'session', orcaSessionId: TASK_CHAT },
      maxDepth: 3
    })
    resurfaceHiddenBotChatForDispatch(runtime.parts.bots, d, dispatch.id)
    await flushMicrotasks()
    expect(getBot().hiddenChats).toBeUndefined()

    // 4. Bot item enters Needs you for that chat
    await setHidden([TASK_CHAT], true)
    resurfaceHiddenBotChats(runtime.parts.bots, getBot().id, [TASK_CHAT])
    await flushMicrotasks()
    expect(getBot().hiddenChats).toBeUndefined()
  })

  it('applies hidden marks on tree reads, self-heals resurfaced chats, and strips hidden for teammates', () => {
    const baseTree: BotChatHostTree = {
      chats: [
        {
          chatId: 'home',
          whoseHome: 'owner',
          title: 'Home Chat',
          origin: 'home',
          live: 'idle',
          lastActiveAt: 1000,
          unread: false,
          closed: false,
          tab: true,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        },
        {
          chatId: 'parked',
          title: 'Parked chat',
          origin: 'side',
          live: 'idle',
          lastActiveAt: 1000,
          unread: false,
          closed: false,
          tab: true,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        },
        {
          chatId: 'woke',
          title: 'Woke by automation',
          origin: 'side',
          live: 'idle',
          lastActiveAt: 2500,
          unread: true,
          closed: false,
          tab: true,
          running: [],
          runningTotal: 0,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ],
      workspaceChats: {}
    }

    const applied = applyHiddenMarksToBotChatTree(baseTree.chats, {
      parked: 2000,
      woke: 2000
    })
    expect(applied.resurfacedIds).toEqual(['woke'])
    expect(applied.chats.find((c) => c.chatId === 'parked')?.hidden).toBe(true)
    expect(applied.chats.find((c) => c.chatId === 'woke')?.hidden).toBeUndefined()

    const hostTree: BotChatHostTree = { ...baseTree, chats: applied.chats }
    const ownerView = botChatTreeForViewer(hostTree, { bot: {}, person: 'owner' }, { page: false })
    expect(ownerView.chats.find((c) => c.chatId === 'parked')?.hidden).toBe(true)

    const teammateView = botChatTreeForViewer(
      hostTree,
      { bot: {}, person: { accountId: 'acct-mate' } },
      { page: false }
    )
    expect(teammateView.chats.find((c) => c.chatId === 'parked')?.hidden).toBeUndefined()
  })
})
