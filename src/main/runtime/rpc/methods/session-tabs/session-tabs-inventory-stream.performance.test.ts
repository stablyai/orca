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
import * as agentSessionProjection from '../../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import {
  createSessionTabsStreamBatchCoalescer,
  MAX_QUEUED_SESSION_TABS_FRAMES,
  RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS
} from '../../../../../renderer/src/runtime/local-structured-session-tabs-sync/session-tabs-stream-coalescer'

type StreamEventRecord = {
  type?: unknown
  worktree?: unknown
  snapshots?: unknown
  tabs?: unknown
}

function asEventRecord(value: unknown): StreamEventRecord {
  if (typeof value !== 'object' || value === null) {
    return {}
  }
  return value
}

function readTabs(value: unknown): { type?: unknown; title?: unknown; chatStatus?: unknown }[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter(
    (entry): entry is { type?: unknown; title?: unknown; chatStatus?: unknown } =>
      typeof entry === 'object' && entry !== null
  )
}

function readSnapshots(value: unknown): StreamEventRecord[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.map(asEventRecord)
}

class StreamingChatTabsRuntime extends OrcaRuntimeService {
  chatStatusStamp = 1_000

  protected override toMobileSessionTabsResult(snapshot: RuntimeMobileSessionTabsSnapshot) {
    const frame = super.toMobileSessionTabsResult(snapshot)
    this.chatStatusStamp += 1
    return {
      ...frame,
      tabs: frame.tabs.map((tab) =>
        tab.type === 'agent-session'
          ? {
              ...tab,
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

  updateChatTitle(worktreeId: string, sessionId: string, title: string): void {
    const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!existing) {
      return
    }
    this.storeMobileSessionSnapshot(worktreeId, {
      ...existing,
      snapshotVersion: existing.snapshotVersion + 1,
      tabs: existing.tabs.map((tab) =>
        tab.type === 'agent-session' && tab.sessionId === sessionId ? { ...tab, title } : tab
      )
    })
    this.scheduleMobileSessionTabsChanged(worktreeId)
  }

  updateTerminalTitle(worktreeId: string, tabId: string, title: string): void {
    const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
    if (!existing) {
      return
    }
    this.storeMobileSessionSnapshot(worktreeId, {
      ...existing,
      snapshotVersion: existing.snapshotVersion + 1,
      tabs: existing.tabs.map((tab) =>
        tab.type === 'terminal' && tab.id === tabId ? { ...tab, title } : tab
      )
    })
    this.scheduleMobileSessionTabsChanged(worktreeId)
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
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('session.tabs.subscribeAll stream coalescing and delta scoping', () => {
  it('keeps desktop stream notifications at 0 for streaming chat/terminal ticks independent of N vs 10N workspaces and tabs', async () => {
    vi.useFakeTimers()
    const runScale = async (worktreeCount: number, tabsPerWorktree: number) => {
      const { runtime } = await seedFleetRuntime(worktreeCount, tabsPerWorktree)
      const events: StreamEventRecord[] = []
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
        (event) => events.push(asEventRecord(event)),
        'agent-sessions'
      )
      expect(events).toHaveLength(1)
      expect(events[0]?.type).toBe('snapshots')
      const censusSnapshots = readSnapshots(events[0]?.snapshots)
      expect(censusSnapshots).toHaveLength(worktreeCount)
      for (const snap of censusSnapshots) {
        const tabs = readTabs(snap.tabs)
        expect(tabs.every((tab) => tab.type === 'agent-session')).toBe(true)
        expect(tabs.every((tab) => tab.chatStatus === undefined)).toBe(true)
      }
      events.length = 0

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

      runtime.updateChatTitle('repo::/wt-0', 'session-0-0', 'Renamed Chat')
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

  it('coalesces mobile bursts and skips desktop projection in O(1) for status-only arrivals independent of N vs 10N', async () => {
    vi.useFakeTimers()
    const runScale = async (worktreeCount: number, tabsPerWorktree: number) => {
      const { runtime } = await seedFleetRuntime(worktreeCount, tabsPerWorktree)
      const desktopEvents: StreamEventRecord[] = []
      const mobileEvents: StreamEventRecord[] = []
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
        (event) => desktopEvents.push(asEventRecord(event)),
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
        (event) => mobileEvents.push(asEventRecord(event))
      )
      desktopEvents.length = 0
      mobileEvents.length = 0
      const projectSpy = vi.spyOn(agentSessionProjection, 'projectAgentSessionTabsSnapshot')

      for (let tick = 0; tick < 20; tick += 1) {
        runtime.touchMobileSessionTabsForWorktree('repo::/wt-0', {
          statusPaneKeys: ['chat:session-0-0']
        })
        runtime.flushCoalescer()
        await runtime.drainDeliveries()
      }
      expect(mobileEvents).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS)
      expect(mobileEvents).toHaveLength(2)
      expect(mobileEvents.every((event) => event.worktree === 'repo::/wt-0')).toBe(true)
      expect(desktopEvents).toHaveLength(0)
      // Desktop O(1) revision gate skips agent-session projection entirely on status-only ticks.
      expect(projectSpy).not.toHaveBeenCalled()
      const counts = {
        desktop: desktopEvents.length,
        mobile: mobileEvents.length,
        desktopProjections: projectSpy.mock.calls.length
      }

      projectSpy.mockRestore()
      desktopAbort.abort()
      mobileAbort.abort()
      await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS * 2)
      return counts
    }

    const small = await runScale(10, 2)
    const large = await runScale(100, 10)
    expect(small).toEqual({ desktop: 0, mobile: 2, desktopProjections: 0 })
    expect(large).toEqual({ desktop: 0, mobile: 2, desktopProjections: 0 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('emits A -> B -> A reverts even when collapsed before the stream, while suppressing pure status ticks', async () => {
    vi.useFakeTimers()
    const { runtime } = await seedFleetRuntime(2, 1)
    const desktopEvents: StreamEventRecord[] = []
    const remoteEvents: StreamEventRecord[] = []
    const desktopAbort = new AbortController()
    const remoteAbort = new AbortController()

    await subscribeSessionTabsInventory(
      {
        runtime,
        connectionId: 'conn-aba-desktop',
        requestId: 'req-aba-desktop',
        signal: desktopAbort.signal,
        clientCapabilities: [SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY]
      },
      (event) => desktopEvents.push(asEventRecord(event)),
      'agent-sessions'
    )
    await subscribeSessionTabsInventory(
      {
        runtime,
        connectionId: 'conn-aba-remote',
        requestId: 'req-aba-remote',
        clientKind: 'runtime',
        signal: remoteAbort.signal,
        clientCapabilities: [SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY]
      },
      (event) => remoteEvents.push(asEventRecord(event))
    )
    desktopEvents.length = 0
    remoteEvents.length = 0

    // Collapse A -> B -> A inside runtime coalescer (no flush between B and A) so the stream sees only v3/A.
    runtime.updateTerminalTitle('repo::/wt-0', 'term-0-0', 'Dirty Shell')
    runtime.updateTerminalTitle('repo::/wt-0', 'term-0-0', 'Shell 0')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()
    // Full-scope paired stream emits v3/A so a concurrent listAll at B recovers; chat-scoped desktop emits 0.
    expect(remoteEvents).toHaveLength(1)
    expect(desktopEvents).toHaveLength(0)
    remoteEvents.length = 0

    // Chat A -> B -> A collapsed before stream: both desktop and remote emit v3/A.
    runtime.updateChatTitle('repo::/wt-0', 'session-0-0', 'Title B')
    runtime.updateChatTitle('repo::/wt-0', 'session-0-0', 'Chat 0')
    runtime.flushCoalescer()
    await runtime.drainDeliveries()
    await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS)
    expect(desktopEvents).toHaveLength(1)
    expect(desktopEvents[0]?.worktree).toBe('repo::/wt-0')
    expect(remoteEvents).toHaveLength(1)
    expect(remoteEvents[0]?.worktree).toBe('repo::/wt-0')

    desktopAbort.abort()
    remoteAbort.abort()
    await vi.advanceTimersByTimeAsync(SESSION_TABS_INVENTORY_COALESCE_INTERVAL_MS * 2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('batches renderer updates per frame, bounds boundary queues under delayed timers, and preserves sender/navigation invariants', () => {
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

    // Burst merging + sender-delta carry + retraction boundary ordering.
    coalescer.push(frame('wt-0', 1))
    expect(batches).toHaveLength(1)
    const senderScope = {
      associations: [],
      principals: [],
      attachments: [],
      revision: { epoch: 'e1', revision: 7 }
    }
    coalescer.push(frame('wt-1', 1, { agentSenderAssociations: senderScope }))
    for (let version = 2; version <= 20; version += 1) {
      coalescer.push(frame('wt-1', version))
    }
    coalescer.push(frame('wt-2', 1, { removed: true }))
    coalescer.push(frame('wt-2', 2, { publicationEpoch: 'epoch-2' }))
    vi.advanceTimersByTime(RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS)
    expect(batches).toHaveLength(2)
    expect(batches[1]).toHaveLength(3)
    expect(batches[1]?.[0]).toMatchObject({
      worktree: 'wt-1',
      snapshotVersion: 20,
      agentSenderAssociations: senderScope
    })
    expect(batches[1]?.[1]).toMatchObject({ worktree: 'wt-2', removed: true })
    expect(batches[1]?.[2]).toMatchObject({
      worktree: 'wt-2',
      publicationEpoch: 'epoch-2',
      snapshotVersion: 2
    })

    // 750 boundary transitions with frozen timer stay capped at 256 queued frames and deliver all in order.
    batches.length = 0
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

    for (let i = 0; i < 20; i += 1) {
      coalescer.push(frame(`wt-cycle-${String(i)}`, 1))
      coalescer.cancel()
    }
    expect(vi.getTimerCount()).toBe(0)
  })
})
