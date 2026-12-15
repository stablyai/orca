import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  createSessionTabsStreamBatchCoalescer,
  RENDERER_SESSION_TABS_COALESCE_INTERVAL_MS
} from './session-tabs-stream-coalescer'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('renderer session.tabs.subscribeAll batch coalescer', () => {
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
    expect(batches.every((batch) => batch.length <= 256)).toBe(true)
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
