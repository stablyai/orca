import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../shared/remote-runtime/protocol/protocol-version'
import {
  SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
  SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { PtyControllerInventory } from '../../../terminal/lifecycle/runtime-pty-controller-contract'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { subscribeSessionTabsInventory } from './session-tabs-inventory'
import { SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS } from './session-tabs-inventory-coalescer'
import {
  createSessionTabsStreamBatchCoalescer,
  MAX_QUEUED_SESSION_TABS_FRAMES,
  RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS
} from '../../../../../renderer/src/runtime/local-structured-session-tabs-sync/session-tabs-stream-coalescer'

class StreamingChatTabsRuntime extends OrcaRuntimeService {
  chatStatusStamp = 1_000
  chatTitleBySession = new Map<string, string>()

  protected override toMobileSessionTabsResult(snapshot: RuntimeMobileSessionTabsSnapshot) {
    const frame = super.toMobileSessionTabsResult(snapshot)
    this.chatStatusStamp += 1
    return {
      ...frame,
      tabs: frame.tabs.map((tab) =>
        tab.type === 'agent-session'
          ? {
              ...tab,
              title: this.chatTitleBySession.get(tab.sessionId) ?? tab.title,
              chatStatus: { state: 'working' as const, updatedAt: this.chatStatusStamp }
            }
          : tab
      )
    }
  }

  protected override async refreshMobileSessionPtyInventory(): Promise<PtyControllerInventory> {
    return {
      livePtyIds: new Set(),
      allLivePtyIds: new Set(),
      terminalIdentityByPtyId: new Map(),
      queriedHostIds: new Set([LOCAL_EXECUTION_HOST_ID])
    }
  }

  flushCoalescer(): void {
    this.mobileSessionTabsNotifyCoalescer.flushAll()
  }

  async drainDeliveries(): Promise<void> {
    await Promise.resolve()
    await Promise.resolve()
    await this['agentProjections'].senders.withPreparedPublication(() => undefined, false)
  }
}

function buildWorktreeSnapshot(
  worktreeIndex: number,
  tabsPerWorktree: number,
  version = 1
): RuntimeMobileSessionTabsSnapshot {
  const worktree = `repo::/wt-${String(worktreeIndex)}`
  const tabs: RuntimeMobileSessionTabsSnapshot['tabs'] = []
  const tabOrder: string[] = []
  for (let i = 0; i < tabsPerWorktree; i += 1) {
    const termId = `term-${String(worktreeIndex)}-${String(i)}`
    const chatId = `chat-${String(worktreeIndex)}-${String(i)}`
    tabs.push(
      {
        type: 'terminal',
        id: termId,
        parentTabId: termId,
        leafId: `leaf-${String(i)}`,
        title: `Shell ${String(i)}`,
        ptyId: `pty-${String(worktreeIndex)}-${String(i)}`,
        isActive: i === 0
      },
      {
        type: 'agent-session',
        id: chatId,
        title: `Chat ${String(i)}`,
        sessionId: `session-${String(worktreeIndex)}-${String(i)}`,
        agent: 'claude',
        isActive: false
      }
    )
    tabOrder.push(termId, chatId)
  }
  return {
    worktree,
    publicationEpoch: `epoch-${String(worktreeIndex)}`,
    snapshotVersion: version,
    activeGroupId: `group-${String(worktreeIndex)}`,
    activeTabId: tabOrder[0] ?? null,
    activeTabType: tabOrder.length > 0 ? 'terminal' : null,
    tabGroups: [
      {
        id: `group-${String(worktreeIndex)}`,
        activeTabId: tabOrder[0] ?? null,
        tabOrder
      }
    ],
    tabs
  }
}

async function seedFleetRuntime(worktreeCount: number, tabsPerWorktree: number) {
  const runtime = new StreamingChatTabsRuntime()
  const snapshots = Array.from({ length: worktreeCount }, (_, index) =>
    buildWorktreeSnapshot(index, tabsPerWorktree, 1)
  )
  await runtime.syncWindowGraph(0, { tabs: [], leaves: [], mobileSessionTabs: snapshots })
  return { runtime, snapshots }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('session.tabs.subscribeAll stream coalescing and delta scoping', () => {
  it('keeps desktop stream notifications at 0 for streaming chat/terminal ticks independent of N vs 10N workspaces and tabs', async () => {
    vi.useFakeTimers()
    const runScale = async (worktreeCount: number, tabsPerWorktree: number) => {
      const { runtime } = await seedFleetRuntime(worktreeCount, tabsPerWorktree)
      const events: Record<string, unknown>[] = []
      const controller = new AbortController()
      await subscribeSessionTabsInventory(
        {
          runtime,
          connectionId: `conn-desktop-${String(worktreeCount)}`,
          requestId: `req-desktop-${String(worktreeCount)}`,
          signal: controller.signal,
          clientCapabilities: [
            SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
            SESSION_TABS_TAB_DELTA_RUNTIME_CAPABILITY
          ]
        },
        (event) => events.push(event as Record<string, unknown>),
        'agent-sessions'
      )
      expect(events).toHaveLength(1)
      expect(events[0]?.type).toBe('snapshots')
      // Census for scope='agent-sessions' strips terminal tabs and chatStatus.
      const censusSnapshots = events[0]?.snapshots as RuntimeMobileSessionTabsResult[]
      expect(censusSnapshots).toHaveLength(worktreeCount)
      for (const snap of censusSnapshots) {
        expect(snap.tabs.every((tab) => tab.type === 'agent-session')).toBe(true)
        expect(snap.tabs.every((tab) => tab.type === 'agent-session' && !tab.chatStatus)).toBe(true)
      }
      events.length = 0

      // 50 streaming chat status ticks + 50 terminal title ticks across worktrees.
      for (let token = 0; token < 50; token += 1) {
        const wt = `repo::/wt-${String(token % worktreeCount)}`
        runtime.touchMobileSessionTabsForWorktree(wt, {
          statusPaneKeys: [`chat:session-${String(token % worktreeCount)}-0`]
        })
        runtime.touchMobileSessionTabsForWorktree(wt, { terminalOnly: true })
        await vi.advanceTimersByTimeAsync(10)
      }
      runtime.flushCoalescer()
      await runtime.drainDeliveries()
      await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS * 2)
      const streamingUpdatedCount = events.length

      // A real chat title change still emits 1 scoped update for only the changed worktree.
      runtime.chatTitleBySession.set('session-0-0', 'Renamed Chat')
      runtime.touchMobileSessionTabsForWorktree('repo::/wt-0')
      runtime.flushCoalescer()
      await runtime.drainDeliveries()
      const renameEvents = events.slice(streamingUpdatedCount)

      controller.abort()
      await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS * 2)
      return { streamingUpdatedCount, renameEvents }
    }

    const small = await runScale(10, 2)
    const large = await runScale(100, 10)

    expect(small.streamingUpdatedCount).toBe(0)
    expect(large.streamingUpdatedCount).toBe(0)
    expect(small.renameEvents).toHaveLength(1)
    expect(large.renameEvents).toHaveLength(1)
    expect(small.renameEvents[0]?.worktree).toBe('repo::/wt-0')
    expect(large.renameEvents[0]?.worktree).toBe('repo::/wt-0')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('coalesces streaming bursts for mobile and suppresses version-only updates for desktop regardless of N vs 10N', async () => {
    vi.useFakeTimers()
    const runScale = async (worktreeCount: number, tabsPerWorktree: number) => {
      const { runtime } = await seedFleetRuntime(worktreeCount, tabsPerWorktree)
      const desktopEvents: Record<string, unknown>[] = []
      const mobileEvents: Record<string, unknown>[] = []
      const desktopAbort = new AbortController()
      const mobileAbort = new AbortController()

      await subscribeSessionTabsInventory(
        {
          runtime,
          connectionId: `conn-d-${String(worktreeCount)}`,
          requestId: `req-d-${String(worktreeCount)}`,
          signal: desktopAbort.signal,
          clientCapabilities: [SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY]
        },
        (event) => desktopEvents.push(event as Record<string, unknown>),
        'agent-sessions'
      )
      await subscribeSessionTabsInventory(
        {
          runtime,
          connectionId: `conn-m-${String(worktreeCount)}`,
          requestId: `req-m-${String(worktreeCount)}`,
          pairedDeviceId: 'phone-1',
          clientKind: 'mobile',
          signal: mobileAbort.signal,
          clientCapabilities: [SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY]
        },
        (event) => mobileEvents.push(event as Record<string, unknown>)
      )
      desktopEvents.length = 0
      mobileEvents.length = 0

      // 20 rapid streaming chat status mutations on wt-0 inside one coalescing window.
      for (let tick = 0; tick < 20; tick += 1) {
        runtime.touchMobileSessionTabsForWorktree('repo::/wt-0', {
          statusPaneKeys: ['chat:session-0-0']
        })
        runtime.flushCoalescer()
        await runtime.drainDeliveries()
      }
      // Leading edge fires immediately; remaining 19 coalesce into 1 trailing flush.
      expect(mobileEvents).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS)
      expect(mobileEvents).toHaveLength(2)
      expect(mobileEvents.every((event) => event.worktree === 'repo::/wt-0')).toBe(true)
      // Desktop saw 0 frames even though mobile triggered 20 snapshotVersion bumps.
      expect(desktopEvents).toHaveLength(0)
      const counts = { desktop: desktopEvents.length, mobile: mobileEvents.length }

      desktopAbort.abort()
      mobileAbort.abort()
      await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS * 2)
      return counts
    }

    const small = await runScale(10, 2)
    const large = await runScale(100, 10)
    expect(small).toEqual({ desktop: 0, mobile: 2 })
    expect(large).toEqual({ desktop: 0, mobile: 2 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('batches renderer stream updates per frame, preserves sender deltas and epoch boundaries, and cleans up on cancel', () => {
    vi.useFakeTimers()
    const appliedBatches: (readonly RuntimeMobileSessionTabsResult[])[] = []
    const coalescer = createSessionTabsStreamBatchCoalescer({
      apply: (frames) => appliedBatches.push(frames)
    })

    const frame = (
      worktree: string,
      snapshotVersion: number,
      extra?: Partial<RuntimeMobileSessionTabsResult> & { removed?: true }
    ): RuntimeMobileSessionTabsResult & { removed?: true } => ({
      worktree,
      publicationEpoch: 'epoch-1',
      snapshotVersion,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: [],
      ...extra
    })

    // Leading edge applies immediately; burst of 30 frames within one 16 ms frame merges into 1 batch.
    coalescer.push(frame('wt-0', 1))
    expect(appliedBatches).toHaveLength(1)

    const senderScope = {
      associations: [],
      principals: [],
      attachments: [],
      revision: { epoch: 'e1', revision: 7 }
    }
    coalescer.push(frame('wt-1', 1, { agentSenderAssociations: senderScope }))
    for (let version = 2; version <= 20; version += 1) {
      // Later frames omit unchanged sender scope; coalesced frame must carry it forward.
      coalescer.push(frame('wt-1', version))
    }
    // Retraction -> recreation boundary must stay ordered as two entries.
    coalescer.push(frame('wt-2', 1, { removed: true }))
    coalescer.push(frame('wt-2', 2, { publicationEpoch: 'epoch-2' }))

    expect(appliedBatches).toHaveLength(1)
    vi.advanceTimersByTime(RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS)
    expect(appliedBatches).toHaveLength(2)
    expect(appliedBatches[1]).toHaveLength(3)
    expect(appliedBatches[1]?.[0]).toMatchObject({
      worktree: 'wt-1',
      snapshotVersion: 20,
      agentSenderAssociations: senderScope
    })
    expect(appliedBatches[1]?.[1]).toMatchObject({ worktree: 'wt-2', removed: true })
    expect(appliedBatches[1]?.[2]).toMatchObject({
      worktree: 'wt-2',
      publicationEpoch: 'epoch-2',
      snapshotVersion: 2
    })

    // 20 cancel cycles leave 0 timers behind.
    for (let i = 0; i < 20; i += 1) {
      coalescer.push(frame(`wt-cycle-${String(i)}`, 1))
      coalescer.cancel()
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('emits A -> B -> A reverts after cooldown so concurrent list refreshes recover, while suppressing A -> A -> A', async () => {
    vi.useFakeTimers()
    const { runtime } = await seedFleetRuntime(2, 1)
    const events: Record<string, unknown>[] = []
    const controller = new AbortController()
    await subscribeSessionTabsInventory(
      {
        runtime,
        connectionId: 'conn-aba',
        requestId: 'req-aba',
        signal: controller.signal,
        clientCapabilities: [SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY]
      },
      (event) => events.push(event as Record<string, unknown>),
      'agent-sessions'
    )
    events.length = 0

    // Arm the stream cooldown via another worktree's real change.
    runtime.chatTitleBySession.set('session-1-0', 'Arm Cooldown')
    runtime.touchMobileSessionTabsForWorktree('repo::/wt-1')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()
    expect(events).toHaveLength(1)
    events.length = 0

    // During cooldown: wt-0 mutates A -> B (which a concurrent listAll could observe), then reverts B -> A.
    runtime.chatTitleBySession.set('session-0-0', 'Title B')
    runtime.touchMobileSessionTabsForWorktree('repo::/wt-0')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()

    runtime.chatTitleBySession.set('session-0-0', 'Chat 0')
    runtime.touchMobileSessionTabsForWorktree('repo::/wt-0')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()

    await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS)
    expect(events).toHaveLength(1)
    expect(events[0]?.worktree).toBe('repo::/wt-0')
    expect((events[0]?.tabs as { title: string }[] | undefined)?.[0]?.title).toBe('Chat 0')
    events.length = 0

    // Let the post-flush cooldown settle, then arm a fresh cooldown and verify pure A -> A -> A emits 0.
    await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS)
    runtime.chatTitleBySession.set('session-1-0', 'Arm Cooldown 2')
    runtime.touchMobileSessionTabsForWorktree('repo::/wt-1')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()
    expect(events).toHaveLength(1)
    events.length = 0

    runtime.touchMobileSessionTabsForWorktree('repo::/wt-0')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()
    runtime.touchMobileSessionTabsForWorktree('repo::/wt-0')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()

    await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS)
    expect(events).toHaveLength(0)

    controller.abort()
    await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS * 2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds queued boundary frames under delayed timers and preserves newer sender scopes and navigationIntent', () => {
    vi.useFakeTimers()
    const batches: (readonly (RuntimeMobileSessionTabsResult & { removed?: true })[])[] = []
    const coalescer = createSessionTabsStreamBatchCoalescer({
      apply: (frames) => batches.push(frames)
    })

    const frame = (
      worktree: string,
      snapshotVersion: number,
      extra?: Partial<RuntimeMobileSessionTabsResult> & { removed?: true }
    ): RuntimeMobileSessionTabsResult & { removed?: true } => ({
      worktree,
      publicationEpoch: 'epoch-1',
      snapshotVersion,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: [],
      ...extra
    })

    // 750 epoch-boundary transitions without advancing timers must cap peak queued frames at 256.
    for (let i = 0; i < 750; i += 1) {
      coalescer.push(frame('wt-bound', i + 1, { publicationEpoch: `epoch-${String(i)}` }))
    }
    coalescer.flush()
    expect(batches.every((batch) => batch.length <= MAX_QUEUED_SESSION_TABS_FRAMES)).toBe(true)
    const delivered = batches.flat()
    expect(delivered).toHaveLength(750)
    expect(delivered[0]?.snapshotVersion).toBe(1)
    expect(delivered[749]?.snapshotVersion).toBe(750)

    // Out-of-order snapshotVersion keeps newer wire sender scope; navigationIntent stays distinct.
    batches.length = 0
    const rev10 = {
      associations: [],
      principals: [],
      attachments: [],
      revision: { epoch: 'e', revision: 10 }
    }
    const rev11 = {
      associations: [],
      principals: [],
      attachments: [],
      revision: { epoch: 'e', revision: 11 }
    }
    coalescer.push(frame('wt-lead', 1))
    coalescer.push(frame('wt-sender', 5, { agentSenderAssociations: rev10 }))
    coalescer.push(frame('wt-sender', 4, { agentSenderAssociations: rev11 }))
    coalescer.push(frame('wt-nav', 1, { navigationIntent: 'follow' }))
    coalescer.push(frame('wt-nav', 2))
    coalescer.flush()

    expect(batches[1]).toHaveLength(3)
    expect(batches[1]?.[0]).toMatchObject({
      worktree: 'wt-sender',
      snapshotVersion: 5,
      agentSenderAssociations: rev11
    })
    expect(batches[1]?.[1]).toMatchObject({
      worktree: 'wt-nav',
      snapshotVersion: 1,
      navigationIntent: 'follow'
    })
    expect(batches[1]?.[2]).toMatchObject({ worktree: 'wt-nav', snapshotVersion: 2 })
    expect(vi.getTimerCount()).toBe(0)
  })
})
