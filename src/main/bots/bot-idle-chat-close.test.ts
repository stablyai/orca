import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  leaveUnfinishedWork,
  exitWhileSettlementFails
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-leftover-settlement.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  asStub,
  botLoc,
  HOME,
  BG_TASK_CHAT,
  TASK_CHAT,
  makeBot,
  makeAuto,
  NO_TASK_CHAT,
  attachChat,
  addOpenItem,
  asyncItemsRemote,
  BOT_ACTOR
} from './bot-finished-chat-close.test-fixture'
import type { RpcContext } from '../runtime/rpc/core'
import type { BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'
import { BotItemWriteRevisions } from './bot-item-write-revisions'
import {
  ChatCloseParams,
  OptionsParams
} from '../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { closeIdleChat } from '../runtime/rpc/methods/structured-sessions/conversation/close-idle-chat'

it('keeps guarded close requests incompatible with an unguarded host', () => {
  const request = { idleSessionId: TASK_CHAT }
  expect(OptionsParams.safeParse(request).success).toBe(false)
  expect(ChatCloseParams.parse(request)).toEqual(request)
  expect(ChatCloseParams.safeParse({ ...request, sessionId: HOME }).success).toBe(false)
  expect(ChatCloseParams.safeParse({ idleSessionId: '' }).success).toBe(false)
})

async function setup(sessionId: string = TASK_CHAT) {
  const r = await createQueuedMessageTestRig({
    sessionId,
    location: botLoc(),
    restartable: true
  })
  setStructuredAgentSessionHost(null)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await r.dispose()
  })
  await r.host.setSessionTabVisibility(sessionId, true)
  if (sessionId === TASK_CHAT) {
    await attachChat(r.host, HOME, 'thread-home')
    await r.host.setSessionTabVisibility(HOME, true)
  }
  const tabPeople = new Map<string, string[]>()
  const runtime = {
    ensureStructuredAgentSessionHost: async () => setStructuredAgentSessionHost(r.host),
    getExistingOrchestrationDb: () => null,
    bots: { list: () => [makeBot(HOME)] },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    botItems: {
      itemWrites: new BotItemWriteRevisions(),
      existingStore: async (): Promise<BotItemsRemote | null> => null
    },
    chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
    chatTabPersonOf: () => 'owner',
    closeChatTabs: async () => ({ hostList: true }),
    captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
    currentLocalStructuredSessionPresentation: () => null,
    retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
    removeCapturedStructuredSessionSavedTabs: vi.fn()
  }
  const ctx = asStub<RpcContext>({ runtime })
  return { r, ctx, runtime, tabPeople }
}

it('closes only an idle owner side chat and keeps its agent read history', async () => {
  const { r, ctx, tabPeople } = await setup()
  await expect(closeIdleChat(HOME, ctx)).rejects.toThrow(/Home Chat/)
  const id = await r.workingSend()
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/working/)
  await r.settleAccepted(id, 'one')
  await eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
  tabPeople.set(TASK_CHAT, ['owner', 'teammate:finish-bot:acct-2'])
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/personal chat/)
  tabPeople.clear()
  const before = await r.host.reads.agentReadPage(TASK_CHAT, 10)
  expect(before.entries.length).toBeGreaterThan(0)
  expect(await closeIdleChat(TASK_CHAT, ctx)).toMatchObject({
    closed: true,
    sessionId: TASK_CHAT
  })
  expect(r.host.isSessionTabVisible(HOME)).toBe(true)
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(false)
  expect((await r.host.reads.agentReadPage(TASK_CHAT, 10)).entries).toEqual(before.entries)
})

it('closes a released chat after a host restart without losing history', async () => {
  const { r, ctx } = await setup()
  await r.settleAccepted(await r.workingSend(), 'one')
  await eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
  expect(await r.stop()).toMatchObject({ ok: true })
  await eventually(() =>
    expect(r.store.getConversation(TASK_CHAT)?.ownerObservation.claimStatus).toBe('released')
  )
  const before = await r.host.reads.agentReadPage(TASK_CHAT, 10)
  expect(before.entries.length).toBeGreaterThan(0)
  await r.crashRestartHostFromDisk()
  expect(r.store.replacedRuntime(TASK_CHAT)?.fence).toBe(
    r.store.getConversation(TASK_CHAT)?.currentFence
  )
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
  await expect(closeIdleChat(TASK_CHAT, ctx)).resolves.toMatchObject({ closed: true })
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(false)
  expect((await r.host.reads.agentReadPage(TASK_CHAT, 10)).entries).toEqual(before.entries)
})

it('keeps an interrupted turn even when the exited owner was released', async () => {
  const { r, ctx } = await setup(HOST_TEST_SESSION)
  await r.settleAccepted(await r.workingSend(), 'one')
  await leaveUnfinishedWork(r)
  await exitWhileSettlementFails(r)
  expect((await r.journal(HOST_TEST_SESSION).reads.newestTurn())?.state).toBe('running')
  await r.crashRestartHostFromDisk()
  await expect(closeIdleChat(HOST_TEST_SESSION, ctx)).rejects.toMatchObject({
    data: { outcome: 'refused', stopped: false }
  })
  expect(r.host.isSessionTabVisible(HOST_TEST_SESSION)).toBe(true)
})

it('keeps a chat waiting for an answer', async () => {
  const { r, ctx } = await setup(HOST_TEST_SESSION)
  await r.workingSend()
  await leaveUnfinishedWork(r, { prompt: true })
  await expect(closeIdleChat(HOST_TEST_SESSION, ctx)).rejects.toThrow(/waiting for an answer/)
})

it('keeps queued input across a crash', async () => {
  const { r, ctx } = await setup()
  await r.workingSend()
  await r.send('follow up', 'queue-if-active').result
  await r.crashRestartHostFromDisk()
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    data: { outcome: 'refused', stopped: false }
  })
  expect(await r.drafts()).toHaveLength(1)
})

it('keeps a chat when a send arrives during the idle check', async () => {
  const { r, ctx } = await setup()
  const check = r.host.currentWorkAtRest.bind(r.host)
  vi.spyOn(r.host, 'currentWorkAtRest').mockImplementationOnce(async (id) => {
    const result = await check(id)
    await r.workingSend()
    return result
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/not confirmed/)
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
})

it('keeps a live owner when restart precedes stop confirmation', async () => {
  const { r, ctx } = await setup()
  expect(await r.stop()).toMatchObject({ ok: true })
  await r.crashRestartHostFromDisk()
  expect(r.store.getConversation(TASK_CHAT)?.ownerObservation.claimStatus).toBe('live')
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    data: { outcome: 'refused', stopped: false }
  })
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
})

it.each([
  { claimStatus: 'live' },
  { claimStatus: 'reserved' },
  { claimStatus: 'conflicted' },
  { unreconciled: true },
  { handoffStage: 'recovering' },
  { kept: true }
] as const)('keeps an unverified or reattached owner after restart: %o', async (override) => {
  const { r, ctx } = await setup()
  expect(await r.stop()).toMatchObject({ ok: true })
  await eventually(() =>
    expect(r.store.getConversation(TASK_CHAT)?.ownerObservation.claimStatus).toBe('released')
  )
  await r.crashRestartHostFromDisk()
  const record = r.store.getConversation(TASK_CHAT)!
  expect(record.ownerObservation.claimStatus).toBe('released')
  if ('kept' in override) {
    vi.spyOn(r.store, 'replacedRuntime').mockReturnValue({ fence: record.currentFence, kept: true })
  } else {
    const read = r.store.getConversation
    vi.spyOn(r.store, 'getConversation').mockImplementation((id) =>
      id === TASK_CHAT
        ? { ...record, ownerObservation: { ...record.ownerObservation, ...override } }
        : read(id)
    )
  }
  const owner = r.store.getConversation(TASK_CHAT)!.ownerObservation
  const replaced = r.store.replacedRuntime(TASK_CHAT)
  expect(replaced?.fence).toBe(record.currentFence)
  expect({
    claimStatus: owner.claimStatus,
    unreconciled: owner.unreconciled,
    handoffStage: owner.handoffStage,
    kept: replaced?.kept === true
  }).toEqual({
    claimStatus: 'released',
    unreconciled: false,
    handoffStage: null,
    kept: false,
    ...override
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    data: { outcome: 'refused', stopped: false }
  })
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
})

it('follows a committed clear from the listed root but refuses a group successor', async () => {
  const { r, ctx, runtime } = await setup()
  const store = r.host.deps.store
  const read = store.getConversation
  const record = read(TASK_CHAT)!
  let root = 'bot-group-member-example'
  vi.spyOn(store, 'getConversation').mockImplementation((id) =>
    id === root || id === NO_TASK_CHAT
      ? {
          ...record,
          sessionId: id,
          conversationCommand: {
            command: 'clear',
            state: 'completed',
            phase: 'committed',
            operationId: 'test-clear',
            callerKey: 'owner',
            replacementSessionId: id === root ? NO_TASK_CHAT : TASK_CHAT
          }
        }
      : read(id)
  )
  const previous = store.latestClearedFrom
  store.latestClearedFrom = (id) =>
    id === TASK_CHAT ? NO_TASK_CHAT : id === NO_TASK_CHAT ? root : null
  onTestFinished(() => {
    store.latestClearedFrom = previous
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/personal chat/)
  root = BG_TASK_CHAT
  const links = new Set<string>([NO_TASK_CHAT])
  Object.assign(runtime, {
    getExternalConversationSeam: () => ({ linkForSession: (id: string) => links.has(id) })
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/personal chat/)
  links.clear()
  await expect(closeIdleChat(root, ctx)).resolves.toMatchObject({
    sessionId: root,
    liveSessionId: TASK_CHAT,
    closed: true
  })
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(false)
})

it('keeps the chat when a thread or background run claims it during idle admission', async () => {
  const { r, ctx, runtime } = await setup()
  const check = r.host.currentWorkAtRest.bind(r.host)
  const linkForSession = vi.fn(() => false)
  Object.assign(runtime, { getExternalConversationSeam: () => ({ linkForSession }) })
  vi.spyOn(r.host, 'currentWorkAtRest')
    .mockImplementationOnce(async (id) => {
      const result = await check(id)
      linkForSession.mockReturnValue(true)
      return result
    })
    .mockImplementationOnce(async (id) => {
      const result = await check(id)
      Object.assign(runtime.lookAround, { botOfLook: () => makeBot().id })
      return result
    })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/not confirmed/)
  linkForSession.mockReturnValue(false)
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/not confirmed/)
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
})

it.each([true, false])(
  'keeps the saved destination of an automation (enabled=%s)',
  async (enabled) => {
    const { ctx, runtime } = await setup()
    Object.assign(runtime, {
      listAutomations: () => [makeAuto('pin', makeBot().id, TASK_CHAT, enabled)]
    })
    await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/personal chat/)
  }
)

it.each([true, false])(
  'keeps a coordinator with a pending dispatch (personal=%s)',
  async (personal) => {
    const { ctx, runtime } = await setup()
    if (personal) {
      runtime.bots.list = () => []
    }
    const d = new OrchestrationDb(':memory:')
    onTestFinished(() => d.close())
    Object.assign(runtime, { getExistingOrchestrationDb: () => d })

    const run = d.createRun({
      objective: 'worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: TASK_CHAT
    })
    const task = d.createTask({ runId: run.id, spec: 'do work' })
    d.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_w1',
      creator: { kind: 'system' },
      maxDepth: 5
    })

    await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/personal chat/)
  }
)

it('closes a personal chat without orchestration debt', async () => {
  const { ctx, runtime } = await setup()
  runtime.bots.list = () => []
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  Object.assign(runtime, { getExistingOrchestrationDb: () => db })
  await expect(closeIdleChat(TASK_CHAT, ctx)).resolves.toMatchObject({ closed: true })
})
it('reports the stop even when the tab is retained', async () => {
  const { ctx, runtime, r } = await setup()
  runtime.closeChatTabs = async () => ({ hostList: false })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    data: {
      sessionId: TASK_CHAT,
      liveSessionId: TASK_CHAT,
      outcome: 'partial',
      effectsApplied: true,
      stopped: true,
      tabRetired: false
    }
  })
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
})
it('distinguishes refusal before stop from failed cleanup after stop', async () => {
  const { ctx, runtime } = await setup()
  await expect(closeIdleChat(HOME, ctx)).rejects.toMatchObject({
    data: {
      liveSessionId: HOME,
      outcome: 'refused',
      effectsApplied: false,
      stopped: false,
      tabRetired: false
    }
  })
  runtime.closeChatTabs = async () => {
    throw new Error('storage offline')
  }
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    data: {
      liveSessionId: TASK_CHAT,
      outcome: 'partial',
      effectsApplied: true,
      stopped: true,
      tabRetired: false
    }
  })
})

it('reports a partial close when the exit cannot read the history it settles', async () => {
  const { ctx, r } = await setup()
  vi.spyOn(r.journal(TASK_CHAT).reads, 'generation').mockRejectedValue(new Error('disk offline'))
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    data: {
      liveSessionId: TASK_CHAT,
      outcome: 'partial',
      effectsApplied: true,
      stopped: true,
      tabRetired: true
    }
  })
})

it('keeps a side chat with open items, including one added during the close', async () => {
  const { ctx, runtime, r } = await setup()
  const items = BotItemsStore.open(':memory:')
  onTestFinished(() => items.dispose())
  const { botItems } = runtime
  let afterRead = () => {}
  const remote = asyncItemsRemote(items)
  botItems.existingStore = async () =>
    asStub<BotItemsRemote>({
      openInChats: async (...args: Parameters<BotItemsRemote['openInChats']>) => {
        const open = await remote.openInChats(...args)
        afterRead()
        return open
      }
    })
  const uid = addOpenItem(items, makeBot().id, TASK_CHAT)
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/open to-do items/)
  items.close(uid, 'canceled', 'No longer needed', BOT_ACTOR, undefined)

  afterRead = () => botItems.itemWrites.bump()
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/not confirmed/)
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)

  afterRead = () => {}
  await expect(closeIdleChat(TASK_CHAT, ctx)).resolves.toMatchObject({ closed: true })
})

it('keeps a side chat whose items cannot be read', async () => {
  const { ctx, runtime, r } = await setup()
  runtime.botItems.existingStore = async () => {
    throw new Error('items offline')
  }
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/could not be checked/)
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(true)
})

async function setupItems() {
  const s = await setup()
  const items = BotItemsStore.open(':memory:')
  onTestFinished(() => items.dispose())
  const remote = asyncItemsRemote(items)
  let readFails = false
  s.runtime.botItems.existingStore = async () =>
    asStub<BotItemsRemote>({
      openInChats: async (...args: Parameters<BotItemsRemote['openInChats']>) => {
        if (readFails) {
          throw new Error('items offline')
        }
        return remote.openInChats(...args)
      }
    })
  // Runs after the stop is proven, before the close returns its receipt.
  const duringStop = (write: () => void) => {
    const closeTabs = s.runtime.closeChatTabs
    s.runtime.closeChatTabs = async () => {
      write()
      return closeTabs()
    }
  }
  return { ...s, items, duringStop, failReads: () => (readFails = true) }
}

it('reports a partial close when an item lands on the chat during the stop', async () => {
  const { ctx, runtime, r, items, duringStop } = await setupItems()
  duringStop(() => {
    addOpenItem(items, makeBot().id, TASK_CHAT)
    runtime.botItems.itemWrites.bump()
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    message: expect.stringMatching(/to-do item was added/),
    data: {
      liveSessionId: TASK_CHAT,
      outcome: 'partial',
      effectsApplied: true,
      stopped: true,
      tabRetired: true,
      items: 'open'
    }
  })
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(false)
})

it('still closes when an item write during the stop belongs to another chat', async () => {
  const { ctx, runtime, items, duringStop } = await setupItems()
  duringStop(() => {
    addOpenItem(items, makeBot().id, NO_TASK_CHAT)
    runtime.botItems.itemWrites.bump()
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).resolves.toMatchObject({ closed: true })
})

it('reports a partial close when items change during the stop and cannot be reread', async () => {
  const { ctx, runtime, duringStop, failReads } = await setupItems()
  duringStop(() => {
    failReads()
    runtime.botItems.itemWrites.bump()
  })
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toMatchObject({
    message: expect.stringMatching(/could not be checked/),
    data: { outcome: 'partial', stopped: true, items: 'unchecked' }
  })
})
