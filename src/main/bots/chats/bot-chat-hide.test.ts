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
  TASK_CHAT,
  testChatId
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

  function setup(options?: {
    beforeSaveHide?: () => Promise<void>
    beforeClearHide?: () => Promise<void>
  }) {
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

    let bot: Bot | null = makeBot(HOME)
    const notifyBotsChanged = vi.fn()
    const statusSnapshot: {
      paneKey: string
      state: 'working' | 'blocked' | 'waiting' | 'done'
      stateStartedAt?: number
    }[] = []
    const pendingHides = new Map<string, Set<symbol>>()
    let tail: Promise<unknown> = Promise.resolve()
    const serialize = <T>(work: () => Promise<T>): Promise<T> => {
      const next = tail.then(work, work)
      tail = next.catch(() => undefined)
      return next
    }

    const records = {
      list: () => (bot ? [bot] : []),
      assertEnabled: () => {},
      beginChatHide: (botId: string, chatIds: readonly string[]) => {
        const token = Symbol('hide')
        for (const chatId of chatIds) {
          const key = `${botId}\u0000${chatId}`
          let set = pendingHides.get(key)
          if (!set) {
            set = new Set()
            pendingHides.set(key, set)
          }
          set.add(token)
        }
        return token
      },
      endChatHide: (botId: string, chatIds: readonly string[], token: symbol) => {
        for (const chatId of chatIds) {
          const key = `${botId}\u0000${chatId}`
          const set = pendingHides.get(key)
          if (set) {
            set.delete(token)
            if (set.size === 0) {
              pendingHides.delete(key)
            }
          }
        }
      },
      hasPendingChatHide: (botId?: string, chatIds?: readonly string[]) => {
        if (pendingHides.size === 0) {
          return false
        }
        if (!botId) {
          return true
        }
        if (chatIds) {
          return chatIds.some((id) => pendingHides.has(`${botId}\u0000${id}`))
        }
        return [...pendingHides.keys()].some((k) => k.startsWith(`${botId}\u0000`))
      },
      invalidatePendingChatHides: (botId: string, chatIds: readonly string[]) => {
        let hit = false
        for (const id of chatIds) {
          if (pendingHides.delete(`${botId}\u0000${id}`)) {
            hit = true
          }
        }
        return hit
      },
      setHiddenChat: (
        botId: string,
        chatId: string,
        hiddenAt: number | null,
        guard?: { token: symbol; chatIds: readonly string[]; minHiddenAt?: number }
      ) =>
        serialize(async () => {
          await options?.beforeSaveHide?.()
          if (
            guard &&
            guard.chatIds.some((id) => !pendingHides.get(`${botId}\u0000${id}`)?.has(guard.token))
          ) {
            return 'cancelled' as const
          }
          if (!bot || bot.id !== botId) {
            return 'missing' as const
          }
          if (hiddenAt !== null && guard?.minHiddenAt !== undefined) {
            const existing = bot.hiddenChats?.[chatId]
            if (existing !== undefined && existing >= guard.minHiddenAt) {
              return 'unchanged' as const
            }
          }
          const nextHidden = withBotHiddenChat(bot.hiddenChats, chatId, hiddenAt)
          if (
            nextHidden?.[chatId] === bot.hiddenChats?.[chatId] &&
            Object.keys(nextHidden ?? {}).length === Object.keys(bot.hiddenChats ?? {}).length
          ) {
            return 'unchanged' as const
          }
          const { hiddenChats: _prev, ...rest } = bot
          bot = { ...rest, ...(nextHidden ? { hiddenChats: nextHidden } : {}) }
          return 'saved' as const
        }),
      clearHiddenChats: (
        botId: string,
        targets: readonly (string | { chatId: string; expectedHiddenAt: number })[]
      ) => {
        const ids = targets.filter((entry): entry is string => typeof entry === 'string')
        if (ids.length > 0) {
          records.invalidatePendingChatHides(botId, ids)
        }
        return serialize(async () => {
          await options?.beforeClearHide?.()
          if (!bot || bot.id !== botId || !bot.hiddenChats) {
            return false
          }
          const toRemove: string[] = []
          for (const target of targets) {
            if (typeof target === 'string') {
              if (Object.hasOwn(bot.hiddenChats, target)) {
                toRemove.push(target)
              }
            } else if (bot.hiddenChats[target.chatId] === target.expectedHiddenAt) {
              toRemove.push(target.chatId)
            }
          }
          if (toRemove.length === 0) {
            return false
          }
          const { changed, next } = withoutBotHiddenChats(bot.hiddenChats, toRemove)
          if (!changed) {
            return false
          }
          const { hiddenChats: _prev, ...rest } = bot
          bot = { ...rest, ...(next ? { hiddenChats: next } : {}) }
          return true
        })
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
        records: {
          teammateOfTerminalHandle: (handle: string) =>
            handle === 'mate-terminal' ? { botId: 'bot-2100', accountId: 'acct-mate' } : null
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

    const setHidden = async (
      chatIds: string[],
      hidden: boolean,
      extra?: { terminalHandle?: string }
    ) =>
      BOT_CHATS_SET_HIDDEN_METHOD.handler(
        { botId: bot!.id, chatIds, hidden },
        asStub<RpcContext>({
          runtime,
          ...(extra?.terminalHandle
            ? { orchestrationCompatibilityEvidence: { terminalHandle: extra.terminalHandle } }
            : {})
        })
      )

    return {
      d,
      fakeHost,
      runtime,
      records,
      notifyBotsChanged,
      statusSnapshot,
      getBot: () => bot!,
      dropBot: () => {
        bot = null
      },
      shareWithTeammate: () => {
        if (!bot) {
          return
        }
        bot = {
          ...bot,
          shares: [
            {
              kind: 'account',
              shareId: 'share-mate',
              accountId: 'acct-mate',
              name: 'Mate',
              email: 'mate@example.com',
              addedAt: 1,
              acceptedAt: 2
            }
          ]
        }
      },
      setHidden
    }
  }

  it('hides and unhides an idle side chat while keeping it live, reachable for mail, and hidden-stamp stable on re-hide', async () => {
    const { d, fakeHost, runtime, notifyBotsChanged, getBot, shareWithTeammate, setHidden } =
      setup()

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
    const firstStamp = getBot().hiddenChats?.[TASK_CHAT]
    expect(firstStamp).toBeTypeOf('number')
    expect(BotSchema.parse(getBot()).hiddenChats?.[TASK_CHAT]).toBe(firstStamp)
    expect(notifyBotsChanged).toHaveBeenCalledWith({ botIds: [getBot().id], kinds: ['chats'] })

    // Re-hiding an unchanged hidden chat later returns already-hidden without rewriting its timestamp.
    const rehideResult = await setHidden([TASK_CHAT], true)
    expect(rehideResult.chats).toEqual([
      { chatId: TASK_CHAT, title: 'Release monitor', status: 'already-hidden' }
    ])
    expect(getBot().hiddenChats?.[TASK_CHAT]).toBe(firstStamp)

    // Unlike Close, the hidden chat stays live, tabbed, and reachable for orchestration mail.
    expect(fakeHost.hasSession(TASK_CHAT)).toBe(true)
    expect(fakeHost.deps.store.isSessionTabVisible(TASK_CHAT)).toBe(true)
    expect(botChatMailReachNow(runtime, getBot(), TASK_CHAT)).toMatchObject({
      kind: 'reachable',
      sessionId: TASK_CHAT
    })
    const ownerListed = listBotChats(
      readAgentSessionRecordStore(),
      d,
      getBot(),
      null,
      runtime.parts.bots.lookAround
    )
    expect(ownerListed.find((entry) => entry.id === TASK_CHAT)).toMatchObject({
      id: TASK_CHAT,
      closed: false,
      hidden: true
    })
    // Teammate list path omits the owner-only hidden mark.
    const teammateListed = listBotChats(
      readAgentSessionRecordStore(),
      d,
      getBot(),
      null,
      runtime.parts.bots.lookAround,
      'chats',
      false
    )
    const teammateRow = teammateListed.find((entry) => entry.id === TASK_CHAT)
    expect(teammateRow).toBeDefined()
    expect(teammateRow?.closed).toBe(false)
    expect(teammateRow?.hidden).toBeUndefined()

    // Local teammate terminals are refused from mutating the owner's hidden state.
    shareWithTeammate()
    await expect(
      setHidden([TASK_CHAT], false, { terminalHandle: 'mate-terminal' })
    ).rejects.toThrow(/Only the owner/)

    // Unhiding clears the persisted mark idempotently.
    expect((await setHidden([TASK_CHAT], false)).chats).toEqual([
      { chatId: TASK_CHAT, title: 'Release monitor', status: 'shown' }
    ])
    expect(getBot().hiddenChats).toBeUndefined()
    expect((await setHidden([TASK_CHAT], false)).chats).toEqual([
      { chatId: TASK_CHAT, title: 'Release monitor', status: 'already-shown' }
    ])
  })

  it('refuses hiding a chat while it is actively working or has a nested running worker', async () => {
    const { d, statusSnapshot, setHidden, getBot } = setup()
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

    // Even after the chat and its direct parent worker finish, a nested running worker blocks hide.
    statusSnapshot.length = 0
    const parentWorker = testChatId(8)
    const childWorker = testChatId(9)
    const run = d.runs.createRun({
      objective: 'Release workflow',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const parentTask = d.tasks.createTask({ runId: run.id, spec: 'Parent worker' })
    const parentDispatch = d.dispatches.createDispatchContext({
      taskId: parentTask.id,
      assigneeHandle: `orca_session_id:${parentWorker}`,
      assigneePaneKey: chatPaneKey(parentWorker),
      creator: { kind: 'session', orcaSessionId: TASK_CHAT },
      maxDepth: 3
    })
    d.dispatchCompletion.completeDispatch(parentDispatch.id)
    const childTask = d.tasks.createTask({ runId: run.id, spec: 'Nested child worker' })
    d.dispatches.createDispatchContext({
      taskId: childTask.id,
      assigneeHandle: `orca_session_id:${childWorker}`,
      assigneePaneKey: chatPaneKey(childWorker),
      creator: { kind: 'session', orcaSessionId: parentWorker },
      maxDepth: 3
    })

    const nestedRes = await setHidden([TASK_CHAT], true)
    expect(nestedRes.chats).toEqual([
      {
        chatId: TASK_CHAT,
        title: 'Release monitor',
        status: 'refused',
        reason: 'Wait until its running workers finish to hide it.'
      }
    ])
    expect(getBot().hiddenChats).toBeUndefined()
  })

  it('queues hide behind an in-flight unhide so the later hide still persists', async () => {
    let releaseClear!: () => void
    const clearWaiting = new Promise<void>((resolve) => {
      releaseClear = resolve
    })
    const { getBot, setHidden } = setup({ beforeClearHide: () => clearWaiting })
    expect((await setHidden([TASK_CHAT], true)).chats[0]?.status).toBe('hidden')

    const unhidePromise = setHidden([TASK_CHAT], false)
    await flushMicrotasks()
    // The unhide is queued inside serialize while hiddenChats still holds the previous mark.
    const rehidePromise = setHidden([TASK_CHAT], true)
    await flushMicrotasks()
    releaseClear()
    await unhidePromise
    const rehideResult = await rehidePromise
    expect(rehideResult.chats[0]?.status).toBe('hidden')
    expect(getBot().hiddenChats?.[TASK_CHAT]).toBeTypeOf('number')
  })

  it('cancels a pending hide when Needs you activity arrives before the write commits, and preserves newer hides on stale clears', async () => {
    let releaseHide!: () => void
    const hideWaiting = new Promise<void>((resolve) => {
      releaseHide = resolve
    })
    const { runtime, records, getBot, setHidden } = setup({
      beforeSaveHide: () => hideWaiting
    })

    const hidePromise = setHidden([TASK_CHAT], true)
    await flushMicrotasks()
    // Activity arrives while the hide write is queued: invalidates the pending hide.
    resurfaceHiddenBotChats(runtime.parts.bots, getBot().id, [TASK_CHAT])
    releaseHide()
    const outcome = await hidePromise
    expect(outcome.chats).toEqual([
      {
        chatId: TASK_CHAT,
        title: 'Release monitor',
        status: 'refused',
        reason: 'Wait until this chat is idle to hide it.'
      }
    ])
    expect(getBot().hiddenChats).toBeUndefined()

    // Conditional clear with stale expectedHiddenAt preserves a newer hide mark.
    await records.setHiddenChat(getBot().id, TASK_CHAT, 5_000)
    expect(
      await records.clearHiddenChats(getBot().id, [{ chatId: TASK_CHAT, expectedHiddenAt: 2_000 }])
    ).toBe(false)
    expect(getBot().hiddenChats?.[TASK_CHAT]).toBe(5_000)
    expect(
      await records.clearHiddenChats(getBot().id, [{ chatId: TASK_CHAT, expectedHiddenAt: 5_000 }])
    ).toBe(true)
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
    expect(applied.resurfaced).toEqual([{ chatId: 'woke', hiddenAt: 2000 }])
    const parkedRow = applied.chats.find((c) => c.chatId === 'parked')
    const wokeRow = applied.chats.find((c) => c.chatId === 'woke')
    expect(parkedRow?.hidden).toBe(true)
    expect(wokeRow).toBeDefined()
    expect(wokeRow?.hidden).toBeUndefined()

    const hostTree: BotChatHostTree = { ...baseTree, chats: applied.chats }
    const ownerView = botChatTreeForViewer(hostTree, { bot: {}, person: 'owner' }, { page: false })
    expect(ownerView.chats.find((c) => c.chatId === 'parked')?.hidden).toBe(true)

    const teammateView = botChatTreeForViewer(
      hostTree,
      { bot: {}, person: { accountId: 'acct-mate' } },
      { page: false }
    )
    const teammateParked = teammateView.chats.find((c) => c.chatId === 'parked')
    expect(teammateParked).toBeDefined()
    expect(teammateParked?.hidden).toBeUndefined()
  })
})
