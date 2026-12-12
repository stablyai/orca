import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../shared/remote-runtime/protocol/protocol-version'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import * as eventLoopYield from '../../../../shared/concurrency/event-loop-yield'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { PtyControllerInventory } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  listSessionTabsInventory,
  subscribeSessionTabsInventory
} from '../../rpc/methods/session-tabs/session-tabs-inventory'
import { MAX_SYNC_TAIL_REPROJECTS } from './collect-session-tabs-frames'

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
})
