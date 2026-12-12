import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../shared/remote-runtime/protocol/protocol-version'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import * as eventLoopYield from '../../../../shared/concurrency/event-loop-yield'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  listSessionTabsInventory,
  subscribeSessionTabsInventory
} from '../../rpc/methods/session-tabs/session-tabs-inventory'
import {
  collectSlicedMobileSessionTabsFrames,
  MAX_SYNC_TAIL_REPROJECTS
} from './collect-session-tabs-frames'

class SlicedCollectionRuntime extends OrcaRuntimeService {
  projectedCount = 0

  protected override toMobileSessionTabsResult(snapshot: RuntimeMobileSessionTabsSnapshot) {
    this.projectedCount += 1
    return super.toMobileSessionTabsResult(snapshot)
  }

  protected override async refreshMobileSessionPtyInventory(): Promise<PtyControllerInventory> {
    return {
      livePtyIds: new Set(),
      allLivePtyIds: new Set(),
      terminalIdentityByPtyId: new Map(),
      queriedHostIds: new Set([LOCAL_EXECUTION_HOST_ID])
    }
  }

  seedWorktree(worktreeId: string, title: string, version = 1): void {
    this.storeMobileSessionSnapshot(worktreeId, {
      worktree: worktreeId,
      publicationEpoch: 'epoch-1',
      snapshotVersion: version,
      activeGroupId: 'group-1',
      activeTabId: `${worktreeId}:tab-1`,
      activeTabType: 'terminal',
      tabs: [
        {
          type: 'terminal',
          id: `${worktreeId}:tab-1`,
          parentTabId: `${worktreeId}:tab-1`,
          leafId: `${worktreeId}:leaf-1`,
          isActive: true,
          title,
          ptyId: `${worktreeId}:pty-1`
        }
      ]
    })
  }

  updateWorktreeNow(worktreeId: string, title: string, version: number): void {
    this.seedWorktree(worktreeId, title, version)
    this.notifyMobileSessionTabsChangedNow(worktreeId, ++this.mobileSessionTabsChangeSequence)
  }

  oweStatusBump(worktreeId: string): void {
    this.mobileSessionTabsByWorktree.oweVersion(worktreeId)
    this.scheduleMobileSessionTabsChanged(worktreeId)
  }

  oweAndPayUnpublishedStatusBump(worktreeId: string): void {
    this.mobileSessionTabsByWorktree.oweUnpublishedVersion(worktreeId)
    const snapshot = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (snapshot) {
      this.settleOwedMobileSessionSnapshotVersion(snapshot)
    }
  }

  removeWorktree(worktreeId: string): void {
    this.mobileSessionTabsByWorktree.delete(worktreeId)
    this.notifyMobileSessionTabsRemoved(worktreeId)
  }

  stallSenderPublicationQueue(): () => void {
    let release!: () => void
    const blocker = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.spyOn(this.agentProjections.senders, 'withPreparedPublication').mockImplementationOnce(
      async (consume) => {
        await blocker
        return consume()
      }
    )
    return release
  }
}

async function createRuntime(): Promise<SlicedCollectionRuntime> {
  const runtime = new SlicedCollectionRuntime()
  await runtime.syncWindowGraph(0, { tabs: [], leaves: [], mobileSessionTabs: [] })
  runtime.seedWorktree('repo::/wt-1', 'Initial 1', 1)
  runtime.seedWorktree('repo::/wt-2', 'Initial 2', 1)
  runtime.seedWorktree('repo::/wt-3', 'Initial 3', 1)
  return runtime
}

function forceYieldAfterEveryFrame(onFirstYield: () => void): void {
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => {
    clock += 9
    return clock
  })
  const realYield = eventLoopYield.yieldToEventLoop
  let yielded = false
  vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
    await realYield()
    if (!yielded) {
      yielded = true
      onFirstYield()
    }
  })
}

type StreamEvent = {
  type?: unknown
  worktree?: unknown
  removed?: unknown
  tabs?: unknown
}

function toStreamEvent(value: unknown): StreamEvent {
  return typeof value === 'object' && value !== null ? value : {}
}

function firstTabTitle(value: unknown): unknown {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined
  }
  const first: unknown = value[0]
  return typeof first === 'object' && first !== null && 'title' in first ? first.title : undefined
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('sliced session-tabs frame collection', () => {
  it('redoes only changed worktrees on listAll including already-projected, later-index, and owed-status updates', async () => {
    const runtime = await createRuntime()
    runtime.seedWorktree('repo::/wt-4', 'Unchanged 4', 1)
    forceYieldAfterEveryFrame(() => {
      runtime.updateWorktreeNow('repo::/wt-1', 'Updated earlier', 2)
      runtime.updateWorktreeNow('repo::/wt-2', 'Updated later', 2)
      runtime.removeWorktree('repo::/wt-3')
    })

    const reply = await listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-list-all'
    })

    expect(reply.snapshots.map((frame) => frame.worktree)).toEqual([
      'repo::/wt-1',
      'repo::/wt-2',
      'repo::/wt-4'
    ])
    expect(reply.snapshots[0]?.tabs[0]?.title).toBe('Updated earlier')
    expect(reply.snapshots[0]?.snapshotVersion).toBe(2)
    expect(reply.snapshots[1]?.tabs[0]?.title).toBe('Updated later')
    expect(reply.snapshots[1]?.snapshotVersion).toBe(2)
    expect(reply.snapshots[2]?.tabs[0]?.title).toBe('Unchanged 4')
    // 4 initial + 2 changed (wt-1, wt-2); unchanged wt-4 is reused without re-projection.
    expect(runtime.projectedCount).toBe(6)
  })

  it('re-projects a worktree when a deferred status bump is owed mid-slice without replacing the snapshot object', async () => {
    const runtime = await createRuntime()
    forceYieldAfterEveryFrame(() => {
      runtime.oweStatusBump('repo::/wt-1')
    })

    const reply = await listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-owed-status'
    })

    expect(reply.snapshots[0]?.snapshotVersion).toBe(2)
    // 3 initial + 1 owed worktree (wt-1); unchanged wt-2 and wt-3 are reused.
    expect(runtime.projectedCount).toBe(4)
  })

  it('re-projects a worktree when oweUnpublishedVersion is owed and paid mid-slice by another caller', async () => {
    const runtime = await createRuntime()
    forceYieldAfterEveryFrame(() => {
      runtime.oweAndPayUnpublishedStatusBump('repo::/wt-1')
      runtime.updateWorktreeNow('repo::/wt-3', 'Updated 3', 2)
    })

    const reply = await listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-unpublished-paid'
    })

    expect(reply.snapshots[0]?.snapshotVersion).toBe(2)
    expect(reply.snapshots[2]?.tabs[0]?.title).toBe('Updated 3')
    // 3 initial + 2 changed (wt-1 paid bump, wt-3 updated); unchanged wt-2 is reused.
    expect(runtime.projectedCount).toBe(5)
  })

  it('replays mid-slice updates and removals after subscribeAll census using start sequence', async () => {
    const runtime = await createRuntime()
    forceYieldAfterEveryFrame(() => {
      runtime.updateWorktreeNow('repo::/wt-1', 'Updated mid-census', 2)
      runtime.removeWorktree('repo::/wt-3')
    })
    const events: StreamEvent[] = []

    await subscribeSessionTabsInventory(
      {
        runtime,
        connectionId: 'conn-1',
        clientId: 'desktop-renderer',
        caller: { kind: 'desktop' },
        requestId: 'req-sub-all'
      },
      (event) => {
        events.push(toStreamEvent(event))
      }
    )

    expect(events[0]?.type).toBe('snapshots')
    const replayed = events.slice(1).filter((event) => event.type === 'updated')
    expect(firstTabTitle(replayed.find((event) => event.worktree === 'repo::/wt-1')?.tabs)).toBe(
      'Updated mid-census'
    )
    expect(replayed.find((event) => event.worktree === 'repo::/wt-3')?.removed).toBe(true)
    runtime.cleanupSubscription('session.tabs:conn-1:*:req-sub-all')
  })

  it('aborts mid-slice when the client disconnects without projecting remaining frames', async () => {
    const runtime = await createRuntime()
    const controller = new AbortController()
    forceYieldAfterEveryFrame(() => {
      controller.abort()
    })

    await expect(
      listSessionTabsInventory({
        runtime,
        clientId: 'desktop-renderer',
        caller: { kind: 'desktop' },
        requestId: 'req-abort',
        signal: controller.signal
      })
    ).rejects.toThrow('client_disconnected')

    expect(runtime.projectedCount).toBe(1)
  })

  it('constructs zero frames when canceled while waiting behind a stalled sender publication queue', async () => {
    const runtime = await createRuntime()
    const release = runtime.stallSenderPublicationQueue()
    const controller = new AbortController()

    const pending = listSessionTabsInventory({
      runtime,
      clientKind: 'mobile',
      requestId: 'req-stalled-queue',
      signal: controller.signal
    })
    await Promise.resolve()
    await Promise.resolve()
    controller.abort()

    await expect(pending).rejects.toThrow('client_disconnected')
    expect(runtime.projectedCount).toBe(0)
    release()
  })

  it('reuses unchanged frames across sequential initial subscribers and invalidates only updated worktrees', async () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const runtime = await createRuntime()
      const events1: StreamEvent[] = []
      const events2: StreamEvent[] = []

      await subscribeSessionTabsInventory(
        {
          runtime,
          connectionId: 'conn-1',
          clientId: 'desktop-renderer',
          caller: { kind: 'desktop' },
          requestId: 'req-sub-1'
        },
        (event) => events1.push(toStreamEvent(event))
      )
      expect(runtime.projectedCount).toBe(3)

      // Second initial subscriber on unchanged snapshots reuses all 3 cached frames.
      await subscribeSessionTabsInventory(
        {
          runtime,
          connectionId: 'conn-2',
          clientId: 'desktop-renderer',
          caller: { kind: 'desktop' },
          requestId: 'req-sub-2'
        },
        (event) => events2.push(toStreamEvent(event))
      )
      expect(runtime.projectedCount).toBe(3)

      // Updating 1 worktree re-projects only that worktree on the next subscriber.
      runtime.updateWorktreeNow('repo::/wt-2', 'Updated 2', 2)
      const reply = await listSessionTabsInventory({
        runtime,
        clientId: 'desktop-renderer',
        caller: { kind: 'desktop' },
        requestId: 'req-list-after-update'
      })
      // 3 initial + 1 live delivery + 1 cache miss for wt-2 = 5 (wt-1 and wt-3 reused).
      expect(reply.snapshots.map((frame) => frame.worktree)).toEqual([
        'repo::/wt-1',
        'repo::/wt-2',
        'repo::/wt-3'
      ])
      expect(reply.snapshots[1]?.tabs[0]?.title).toBe('Updated 2')
      expect(runtime.projectedCount).toBe(5)

      runtime.cleanupSubscription('session.tabs:conn-1:*:req-sub-1')
      runtime.cleanupSubscription('session.tabs:conn-2:*:req-sub-2')
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('coalesces overlapping full inventory requests while keeping independent cancellation and ordering', async () => {
    const runtime = await createRuntime()
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 9
      return clock
    })
    const controller1 = new AbortController()
    const controller2 = new AbortController()

    const first = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-overlap-1',
      signal: controller1.signal
    })
    const second = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-overlap-2',
      signal: controller2.signal
    })

    const [reply1, reply2] = await Promise.all([first, second])
    expect(reply1.snapshots.map((frame) => frame.worktree)).toEqual([
      'repo::/wt-1',
      'repo::/wt-2',
      'repo::/wt-3'
    ])
    expect(reply2.snapshots.map((frame) => frame.worktree)).toEqual([
      'repo::/wt-1',
      'repo::/wt-2',
      'repo::/wt-3'
    ])
    // Both overlapping callers shared one projection pass.
    expect(runtime.projectedCount).toBe(3)

    // Now test aborting caller 1 mid-slice while caller 2 remains active.
    runtime.updateWorktreeNow('repo::/wt-1', 'Updated for cancel', 2)
    runtime.updateWorktreeNow('repo::/wt-2', 'Updated 2 for cancel', 2)
    runtime.updateWorktreeNow('repo::/wt-3', 'Updated 3 for cancel', 2)
    const beforeCancelCount = runtime.projectedCount
    const cancel1 = new AbortController()
    const keep2 = new AbortController()
    const realYield = eventLoopYield.yieldToEventLoop
    let abortedFirst = false
    vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
      await realYield()
      if (!abortedFirst) {
        abortedFirst = true
        cancel1.abort()
      }
    })

    const req1 = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-cancel-1',
      signal: cancel1.signal
    })
    const req2 = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-cancel-2',
      signal: keep2.signal
    })

    await expect(req1).rejects.toThrow('client_disconnected')
    const keptReply = await req2
    expect(keptReply.snapshots.map((frame) => frame.worktree)).toEqual([
      'repo::/wt-1',
      'repo::/wt-2',
      'repo::/wt-3'
    ])
    expect(keptReply.snapshots[0]?.tabs[0]?.title).toBe('Updated for cancel')
    expect(runtime.projectedCount - beforeCancelCount).toBe(3)
  })

  it('bounds the synchronous redo tail by catching up in sliced passes when many worktrees mutate mid-slice', async () => {
    const runtime = new SlicedCollectionRuntime()
    await runtime.syncWindowGraph(0, { tabs: [], leaves: [], mobileSessionTabs: [] })
    const count = MAX_SYNC_TAIL_REPROJECTS + 10
    for (let i = 0; i < count; i += 1) {
      runtime.seedWorktree(`repo::/wt-${i}`, `Initial ${i}`, 1)
    }

    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 9
      return clock
    })
    const realYield = eventLoopYield.yieldToEventLoop
    let yieldCalls = 0
    let mutated = false
    vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
      yieldCalls += 1
      await realYield()
      if (!mutated) {
        mutated = true
        for (let i = 0; i < count; i += 1) {
          runtime.updateWorktreeNow(`repo::/wt-${i}`, `Bulk ${i}`, 2)
        }
      }
    })

    const reply = await listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-bounded-tail'
    })

    expect(reply.snapshots).toHaveLength(count)
    expect(reply.snapshots[0]?.tabs[0]?.title).toBe('Bulk 0')
    expect(reply.snapshots[count - 1]?.tabs[0]?.title).toBe(`Bulk ${count - 1}`)
    // Initial pass yields (count - 1) times plus sliced catch-up pass yields (count - 1) times;
    // an unbounded synchronous redo tail would only yield during the initial pass.
    expect(yieldCalls).toBeGreaterThanOrEqual((count - 1) * 2)
  })

  function makeChatRow(
    paneKey: string,
    worktreeId: string,
    state: 'working' | 'done',
    receivedAt: number
  ): AgentStatusIpcPayload {
    return {
      connectionId: 'conn-chat',
      paneKey,
      worktreeId,
      agentType: 'codex',
      state,
      prompt: '',
      stateStartedAt: receivedAt,
      receivedAt
    }
  }

  function makeChatSnapshot(worktreeId: string, sessionId: string, title = 'Chat') {
    return {
      worktree: worktreeId,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: 'group-1',
      activeTabId: `chat:${sessionId}`,
      activeTabType: 'agent-session' as const,
      tabs: [
        {
          type: 'agent-session' as const,
          id: `chat:${sessionId}`,
          sessionId,
          agent: 'codex',
          isActive: true,
          title
        }
      ]
    }
  }

  it('revalidates already-projected owed/live chat frames for a late phone caller joining an in-flight pass', async () => {
    const chatPane = chatPaneKey('chat-1')
    const chatStatusByPane = new Map<string, AgentStatusIpcPayload[]>([
      [chatPane, [makeChatRow(chatPane, 'repo::/wt-1', 'working', 100)]]
    ])
    const runtime = new OrcaRuntimeService(null, undefined, {
      getAgentProviderSessionRowsForPane: (paneKey) => chatStatusByPane.get(paneKey) ?? [],
      getPublicAgentStatusSnapshotForPane: (paneKey) => chatStatusByPane.get(paneKey) ?? []
    })
    await runtime.syncWindowGraph(0, {
      tabs: [],
      leaves: [],
      mobileSessionTabs: [
        makeChatSnapshot('repo::/wt-1', 'chat-1'),
        makeChatSnapshot('repo::/wt-2', 'chat-2'),
        makeChatSnapshot('repo::/wt-3', 'chat-3')
      ]
    })

    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 9
      return clock
    })
    let releaseYield!: () => void
    const firstYieldGate = new Promise<void>((resolve) => {
      releaseYield = resolve
    })
    let markEnteredYield!: () => void
    const enteredFirstYield = new Promise<void>((resolve) => {
      markEnteredYield = resolve
    })
    const realYield = eventLoopYield.yieldToEventLoop
    let yieldCount = 0
    vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
      yieldCount += 1
      if (yieldCount === 1) {
        markEnteredYield()
        await firstYieldGate
      }
      await realYield()
    })

    const desktopReq = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-desktop-late-join'
    })
    // Wait until the first slice projected repo::/wt-1 as working v1 and paused at yield.
    await enteredFirstYield
    expect(yieldCount).toBe(1)

    // Chat finishes while yielded; with no phone listening yet, touch owes an unpublished version without bumping sequence.
    chatStatusByPane.set(chatPane, [makeChatRow(chatPane, 'repo::/wt-1', 'done', 200)])
    runtime.touchSessionTabList(
      { workspaceId: 'repo::/wt-1', holder: undefined },
      { statusPaneKeys: [chatPane] }
    )

    const phoneReq = listSessionTabsInventory({
      runtime,
      clientId: 'phone-1',
      caller: { kind: 'paired-device', deviceId: 'phone-1' },
      requestId: 'req-phone-late-join'
    })
    releaseYield()

    await desktopReq
    const phoneReply = await phoneReq
    const wt1 = phoneReply.snapshots.find((frame) => frame.worktree === 'repo::/wt-1')
    expect(wt1?.snapshotVersion).toBe(2)
    expect(wt1?.tabs[0]?.type === 'agent-session' ? wt1.tabs[0].chatStatus?.state : undefined).toBe(
      'done'
    )
  })

  it('starts a fresh pass cleanly when a new caller connects after the sole caller cancels at a yield', async () => {
    const runtime = await createRuntime()
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 9
      return clock
    })
    let releaseYield!: () => void
    const yieldGate = new Promise<void>((resolve) => {
      releaseYield = resolve
    })
    let markPaused!: () => void
    const enteredYield = new Promise<void>((resolve) => {
      markPaused = resolve
    })
    const realYield = eventLoopYield.yieldToEventLoop
    let paused = false
    vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
      if (!paused) {
        paused = true
        markPaused()
        await yieldGate
      }
      await realYield()
    })

    const soleAbort = new AbortController()
    const canceledReq = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-sole-cancel',
      signal: soleAbort.signal
    })
    await enteredYield
    expect(paused).toBe(true)

    soleAbort.abort()
    await expect(canceledReq).rejects.toThrow('client_disconnected')

    // Reconnect BEFORE the aborted pass resumes from its yield.
    const freshReq = listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-fresh-reconnect'
    })
    releaseYield()

    const freshReply = await freshReq
    expect(freshReply.snapshots.map((frame) => frame.worktree)).toEqual([
      'repo::/wt-1',
      'repo::/wt-2',
      'repo::/wt-3'
    ])
  })

  it('uses chatPaneKey with its leaf suffix so active chat hook status changes never serve stale cached frames under oracle', async () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const chatPane = chatPaneKey('chat-active')
      const chatStatusByPane = new Map<string, AgentStatusIpcPayload[]>([
        [chatPane, [makeChatRow(chatPane, 'repo::/wt-chat', 'working', 100)]]
      ])
      // Do NOT override toMobileSessionTabsResult so the real layout-cache oracle runs.
      const runtime = new OrcaRuntimeService(null, undefined, {
        getAgentProviderSessionRowsForPane: (paneKey) => chatStatusByPane.get(paneKey) ?? [],
        getPublicAgentStatusSnapshotForPane: (paneKey) => chatStatusByPane.get(paneKey) ?? []
      })
      await runtime.syncWindowGraph(0, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: [makeChatSnapshot('repo::/wt-chat', 'chat-active', 'Active Chat')]
      })

      const first = await listSessionTabsInventory({
        runtime,
        clientId: 'desktop-renderer',
        caller: { kind: 'desktop' },
        requestId: 'req-chat-1'
      })
      expect(
        first.snapshots[0]?.tabs[0]?.type === 'agent-session'
          ? first.snapshots[0].tabs[0].chatStatus?.state
          : undefined
      ).toBe('working')

      // Mutate only the hook row at chatPaneKey without bumping snapshotVersion or changeSequence.
      chatStatusByPane.set(chatPane, [makeChatRow(chatPane, 'repo::/wt-chat', 'done', 200)])

      const second = await listSessionTabsInventory({
        runtime,
        clientId: 'phone-1',
        caller: { kind: 'paired-device', deviceId: 'phone-1' },
        requestId: 'req-chat-2'
      })
      expect(
        second.snapshots[0]?.tabs[0]?.type === 'agent-session'
          ? second.snapshots[0].tabs[0].chatStatus?.state
          : undefined
      ).toBe('done')
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('keeps the synchronous tail limit enforced on the final attempt under sustained churn across 100 uncacheable worktrees', async () => {
    const snapshots = new Map<string, RuntimeMobileSessionTabsSnapshot>()
    for (let i = 0; i < 100; i += 1) {
      const wt = `repo::/wt-${i}`
      snapshots.set(wt, {
        worktree: wt,
        publicationEpoch: 'epoch-1',
        snapshotVersion: 1,
        activeGroupId: 'group-1',
        activeTabId: `${wt}:tab-1`,
        activeTabType: 'terminal',
        tabs: [
          {
            type: 'terminal',
            id: `${wt}:tab-1`,
            parentTabId: `${wt}:tab-1`,
            leafId: `${wt}:leaf-1`,
            isActive: true,
            title: `Worktree ${i}`
          }
        ]
      })
    }

    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 9
      return clock
    })
    let changeSequence = 1
    const realYield = eventLoopYield.yieldToEventLoop
    vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
      changeSequence += 1
      await realYield()
    })

    let inSyncTail = false
    let syncTailProjections = 0
    let maxSyncTailProjections = 0

    const result = await collectSlicedMobileSessionTabsFrames({
      readSnapshots: () => snapshots.values(),
      readCurrentSnapshot: (wt) => snapshots.get(wt),
      readFreshnessToken: () => undefined,
      readChangeSequence: () => changeSequence,
      projectFrame: (snapshot) => {
        if (inSyncTail) {
          syncTailProjections += 1
        }
        return {
          worktree: snapshot.worktree,
          publicationEpoch: snapshot.publicationEpoch,
          snapshotVersion: snapshot.snapshotVersion,
          activeGroupId: snapshot.activeGroupId,
          activeTabId: snapshot.activeTabId,
          activeTabType: snapshot.activeTabType,
          tabs: []
        }
      },
      finalize: (frames) => frames,
      withSyncTail: (consume) => {
        syncTailProjections = 0
        inSyncTail = true
        try {
          return consume()
        } finally {
          inSyncTail = false
          maxSyncTailProjections = Math.max(maxSyncTailProjections, syncTailProjections)
        }
      },
      redoOnChange: true,
      frameCache: new Map()
    })

    expect(result.snapshots).toHaveLength(100)
    expect(result.snapshots.map((frame) => frame.worktree)).toEqual(
      Array.from({ length: 100 }, (_, i) => `repo::/wt-${i}`)
    )
    expect(result.provenCurrent).toBe(false)
    expect(maxSyncTailProjections).toBeLessThanOrEqual(MAX_SYNC_TAIL_REPROJECTS)
  })

  it('does not certify authoritative, drops removed worktrees, and schedules follow-up convergence under steady churn across 18 worktrees', async () => {
    const runtime = new SlicedCollectionRuntime()
    await runtime.syncWindowGraph(0, { tabs: [], leaves: [], mobileSessionTabs: [] })
    const count = 18
    for (let i = 0; i < count; i += 1) {
      runtime.seedWorktree(`repo::/wt-${i}`, `Initial ${i}`, 1)
    }

    const receivedUpdates = new Map<string, string>()
    await subscribeSessionTabsInventory(
      {
        runtime,
        connectionId: 'conn-churn',
        clientId: 'desktop-renderer',
        caller: { kind: 'desktop' },
        requestId: 'req-sub-churn'
      },
      (event) => {
        const parsed = toStreamEvent(event)
        if (
          parsed.type === 'updated' &&
          typeof parsed.worktree === 'string' &&
          typeof parsed.tabs?.[0]?.title === 'string'
        ) {
          receivedUpdates.set(parsed.worktree, parsed.tabs[0].title)
        }
      }
    )

    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 9
      return clock
    })
    const realYield = eventLoopYield.yieldToEventLoop
    let yieldCalls = 0
    let passMutated = 0
    const yieldsPerPass = count - 1
    vi.spyOn(eventLoopYield, 'yieldToEventLoop').mockImplementation(async () => {
      yieldCalls += 1
      await realYield()
      const passIndex = Math.floor((yieldCalls - 1) / yieldsPerPass) + 1
      if (passIndex > passMutated && passIndex <= 4) {
        passMutated = passIndex
        if (passIndex <= 3) {
          for (let i = 0; i < count; i += 1) {
            runtime.updateWorktreeNow(`repo::/wt-${i}`, `Pass ${passIndex + 1} ${i}`, passIndex + 1)
          }
        } else {
          runtime.removeWorktree(`repo::/wt-${count - 1}`)
          for (let i = 0; i < count - 1; i += 1) {
            runtime.updateWorktreeNow(`repo::/wt-${i}`, `Pass 5 ${i}`, 5)
          }
        }
      }
    })

    try {
      const reply = await runtime.listAllMobileSessionTabsInventory()
      expect(reply.authoritative).toBeUndefined()
      expect(reply.snapshots.map((frame) => frame.worktree)).toEqual(
        Array.from({ length: count - 1 }, (_, i) => `repo::/wt-${i}`)
      )
      expect(reply.snapshots.some((frame) => frame.worktree === `repo::/wt-${count - 1}`)).toBe(
        false
      )
      // Wait for the scheduled follow-up publication to flush and converge listeners to Pass 5.
      await vi.waitFor(() => {
        expect(receivedUpdates.get('repo::/wt-0')).toBe('Pass 5 0')
        expect(receivedUpdates.get(`repo::/wt-${count - 2}`)).toBe(`Pass 5 ${count - 2}`)
      })
    } finally {
      runtime.cleanupSubscription('session.tabs:conn-churn:*:req-sub-churn')
    }
  })
})
