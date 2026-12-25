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
