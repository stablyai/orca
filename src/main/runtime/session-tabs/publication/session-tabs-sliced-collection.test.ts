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
  it('redoes listAll when a worktree changes or is removed mid-slice', async () => {
    const runtime = await createRuntime()
    forceYieldAfterEveryFrame(() => {
      runtime.updateWorktreeNow('repo::/wt-1', 'Updated mid-slice', 2)
      runtime.removeWorktree('repo::/wt-3')
    })

    const reply = await listSessionTabsInventory({
      runtime,
      clientId: 'desktop-renderer',
      caller: { kind: 'desktop' },
      requestId: 'req-list-all'
    })

    expect(reply.snapshots.map((frame) => frame.worktree)).toEqual(['repo::/wt-1', 'repo::/wt-2'])
    expect(reply.snapshots[0]?.tabs[0]?.title).toBe('Updated mid-slice')
    expect(reply.snapshots[0]?.snapshotVersion).toBe(2)
    // Only the 1 changed worktree is re-projected; unchanged wt-2 is reused (3 initial + 1 redo).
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
})
