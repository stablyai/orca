import { afterEach, expect, it } from 'vitest'
import { createWorktreeTabBucketProjection } from '@/lib/workspace/tabs/worktree-tab-bucket-projection'
import {
  linkRecordWrite,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import {
  clearTerminalProviderGoneSessions,
  probeTerminalProviderGoneSessions
} from '../provider-snapshots/terminal-provider-gone-sessions'
import {
  BackgroundMountTabOwners,
  planColdActivationTabDeferral,
  pruneClosedBackgroundMountTabs,
  revealActivationDeferredTabs,
  shouldMountBackgroundWorktreeTab
} from './background-terminal-worktree-mount'
import { collectImmediateActivationTerminalTabIds } from './terminal-cold-activation'
import {
  isUnboundRestoredTerminalTab,
  type UnboundRestoredTabState
} from './unbound-restored-terminal-tab'

afterEach(() => {
  clearTerminalProviderGoneSessions()
})

class CountingBackgroundMountTabOwners extends BackgroundMountTabOwners {
  ownerVisits = 0
  lookups = 0

  resetCounts(): void {
    this.ownerVisits = 0
    this.lookups = 0
  }

  override *[Symbol.iterator](): MapIterator<[string, ReadonlySet<string>]> {
    for (const entry of super[Symbol.iterator]()) {
      this.ownerVisits += 1
      yield entry
    }
  }

  override *entries(): MapIterator<[string, ReadonlySet<string>]> {
    for (const entry of super.entries()) {
      this.ownerVisits += 1
      yield entry
    }
  }

  override *keys(): MapIterator<string> {
    for (const key of super.keys()) {
      this.ownerVisits += 1
      yield key
    }
  }

  override get(key: string): ReadonlySet<string> | undefined {
    this.lookups += 1
    return super.get(key)
  }
}

function trackBucketReads<T extends Record<string, readonly { id: string }[]>>(
  record: T,
  onRead: () => void,
  previousProxy?: T,
  changedKeys?: Iterable<string>
): T {
  const proxy = new Proxy(record, {
    get(target, prop) {
      if (typeof prop === 'string') {
        onRead()
        return target[prop]
      }
      return undefined
    }
  })
  if (previousProxy && changedKeys) {
    linkRecordWrite(proxy, previousProxy, changedKeys)
  }
  return proxy
}

// Guards #51151 / item 287: visiting N or 10N workspaces with restored gone-PTY terminal tabs
// must defer mounting all hidden never-viewed tabs, make 0 owner visits on unchanged activations
// or terminal-empty workspace switches, inspect only affected owners on localized closes, and
// keep live-PTY tabs attached while admitting deferred tabs immediately on first view.
it('defers never-viewed restored tabs with gone PTYs and skips unchanged retained owners across N and 10N workspaces', async () => {
  const simulateWorkspaceVisits = async (count: number) => {
    clearTerminalProviderGoneSessions()
    const goneIds = Array.from({ length: count }, (_, i) => `wt-${i}@@gone-${i}`)
    await probeTerminalProviderGoneSessions(goneIds, async (ids) => ids)

    const restrictions = new CountingBackgroundMountTabOwners()
    const deferred = new CountingBackgroundMountTabOwners()
    const mountedWorktreeIds = new Set<string>()
    const rawTabsByWorktree: Record<string, { id: string }[]> = {
      'wt-empty-a': [],
      'wt-empty-b': []
    }
    const state: UnboundRestoredTabState = {
      ptyIdsByTabId: {},
      terminalLayoutsByTabId: {},
      pendingStartupByTabId: {}
    }

    let mountedIdleCount = 0
    for (let i = 0; i < count; i++) {
      const worktreeId = `wt-${i}`
      const tabId = `tab-${i}`
      const ptyId = goneIds[i]
      mountedWorktreeIds.add(worktreeId)
      rawTabsByWorktree[worktreeId] = [{ id: tabId }]
      state.ptyIdsByTabId[tabId] = [ptyId]
      state.terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': ptyId }
      }
      const tab = {
        id: tabId,
        ptyId,
        restoredFromSession: true as const
      }
      // Mirror deriveActiveSurfaceForWorktree: activeTabId / rememberedActiveTabId still point to
      // the hidden terminal tab even while the workspace's active unified tab is a chat tab.
      const immediateTabIds = collectImmediateActivationTerminalTabIds({
        worktreeId,
        worktreeTabs: [tab],
        worktreeGroups: [{ activeTabId: `chat-tab-${i}` }],
        unifiedTabs: [
          { id: `chat-tab-${i}`, contentType: 'agent-session', entityId: `session-${i}` },
          { id: `term-unified-${i}`, contentType: 'terminal', entityId: tabId }
        ],
        activeTabId: tabId,
        rememberedActiveTabId: tabId,
        activeTabType: 'agent-session',
        activityTerminalPortals: [],
        pendingStartupByTabId: state.pendingStartupByTabId
      })
      const isDeferrable = !immediateTabIds.has(tabId) && isUnboundRestoredTerminalTab(tab, state)
      planColdActivationTabDeferral({
        restrictions,
        deferredMountTabIdsByWorktree: deferred,
        worktreeId,
        allTabIds: [tabId],
        isTabLive: () => false,
        isTabDeferrable: () => isDeferrable,
        immediateTabIds
      })
      if (shouldMountBackgroundWorktreeTab(restrictions.get(worktreeId) ?? null, tabId)) {
        mountedIdleCount += 1
      }
    }

    const projection = createWorktreeTabBucketProjection<{ id: string }, { id: string }>({
      projectTab: (tab) => tab,
      isSameProjectedTab: (previous, next) => previous.id === next.id
    })
    const initialProjectedTabs = projection.project(rawTabsByWorktree)
    let bucketReads = 0
    const trackedTabsByWorktree = trackBucketReads(initialProjectedTabs, () => {
      bucketReads += 1
    })

    // Prime the prune cache once.
    pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      trackedTabsByWorktree,
      deferred
    )

    // Unchanged activation must return before enumerating any retained owner or reading any bucket.
    restrictions.resetCounts()
    deferred.resetCounts()
    bucketReads = 0
    const changedOnUnchangedRender = pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      trackedTabsByWorktree,
      deferred
    )
    const unchangedOwnerVisits = restrictions.ownerVisits + deferred.ownerVisits
    const unchangedLookups = restrictions.lookups + deferred.lookups
    const unchangedBucketReads = bucketReads

    // Switching between two terminal-empty workspaces must also make 0 retained-owner visits.
    restrictions.resetCounts()
    deferred.resetCounts()
    bucketReads = 0
    for (const emptyWorktreeId of ['wt-empty-a', 'wt-empty-b']) {
      const immediateTabIds = collectImmediateActivationTerminalTabIds({
        worktreeId: emptyWorktreeId,
        worktreeTabs: [],
        worktreeGroups: [{ activeTabId: `chat-${emptyWorktreeId}` }],
        unifiedTabs: [
          { id: `chat-${emptyWorktreeId}`, contentType: 'agent-session', entityId: emptyWorktreeId }
        ],
        activeTabId: null,
        rememberedActiveTabId: null,
        activeTabType: 'agent-session',
        activityTerminalPortals: [],
        pendingStartupByTabId: state.pendingStartupByTabId
      })
      planColdActivationTabDeferral({
        restrictions,
        deferredMountTabIdsByWorktree: deferred,
        worktreeId: emptyWorktreeId,
        allTabIds: [],
        isTabLive: () => false,
        isTabDeferrable: () => false,
        immediateTabIds
      })
      // Reset counts from planColdActivationTabDeferral's active-workspace lookup before measuring prune.
      restrictions.resetCounts()
      deferred.resetCounts()
      bucketReads = 0
      pruneClosedBackgroundMountTabs(
        restrictions,
        mountedWorktreeIds,
        trackedTabsByWorktree,
        deferred
      )
    }
    const emptySwitchOwnerVisits = restrictions.ownerVisits + deferred.ownerVisits
    const emptySwitchLookups = restrictions.lookups + deferred.lookups
    const emptySwitchBucketReads = bucketReads

    // Addressed single-tab close via replaceTabBuckets + projection touches only the closed owner.
    const nextSourceTabs = replaceTabBuckets<{ id: string }>(rawTabsByWorktree, [['wt-1', []]])
    const nextProjectedTabs = projection.project(nextSourceTabs)
    const trackedAfterCloseTabs = trackBucketReads(
      nextProjectedTabs,
      () => {
        bucketReads += 1
      },
      trackedTabsByWorktree,
      ['wt-1']
    )
    restrictions.resetCounts()
    deferred.resetCounts()
    bucketReads = 0
    const changedOnTabClose = pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      trackedAfterCloseTabs,
      deferred
    )
    const closeOwnerVisits = restrictions.ownerVisits + deferred.ownerVisits
    const closeLookups = restrictions.lookups + deferred.lookups
    const closeBucketReads = bucketReads
    const closedTabPruned = !restrictions.has('wt-1') && !deferred.has('wt-1')

    // Ownership mutation on one owner prunes only that owner without walking unrelated owners.
    restrictions.set('wt-2', new Set(['tab-2', 'stale-tab']))
    restrictions.resetCounts()
    deferred.resetCounts()
    bucketReads = 0
    const changedOnOwnershipMutation = pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      trackedAfterCloseTabs,
      deferred
    )
    const ownershipMutationOwnerVisits = restrictions.ownerVisits + deferred.ownerVisits
    const ownershipMutationBucketReads = bucketReads
    const staleOwnershipTabPruned =
      restrictions.get('wt-2')?.has('tab-2') === true &&
      restrictions.get('wt-2')?.has('stale-tab') === false

    // Unannotated whole-record topology replacement still falls back and prunes closed tabs.
    const unannotatedAfterCloseTabs = { ...nextProjectedTabs, 'wt-3': [] }
    const changedOnUnannotatedClose = pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      unannotatedAfterCloseTabs,
      deferred
    )
    const unannotatedClosePruned = !restrictions.has('wt-3') && !deferred.has('wt-3')

    // First view of a deferred tab (switching the group's active unified tab to the terminal) admits it immediately.
    const firstViewImmediate = collectImmediateActivationTerminalTabIds({
      worktreeId: 'wt-0',
      worktreeTabs: [{ id: 'tab-0' }],
      worktreeGroups: [{ activeTabId: 'term-unified-0' }],
      unifiedTabs: [
        { id: 'chat-tab-0', contentType: 'agent-session', entityId: 'session-0' },
        { id: 'term-unified-0', contentType: 'terminal', entityId: 'tab-0' }
      ],
      activeTabId: 'tab-0',
      rememberedActiveTabId: 'tab-0',
      activeTabType: 'terminal',
      activityTerminalPortals: [],
      pendingStartupByTabId: state.pendingStartupByTabId
    })
    revealActivationDeferredTabs({
      restrictions,
      deferredMountTabIdsByWorktree: deferred,
      worktreeId: 'wt-0',
      allTabIds: ['tab-0'],
      immediateTabIds: firstViewImmediate
    })
    const admittedOnFirstView = shouldMountBackgroundWorktreeTab(
      restrictions.get('wt-0') ?? null,
      'tab-0'
    )

    // A tab whose restored PTY is still alive is never deferred.
    const liveTabId = 'tab-live'
    const livePtyId = 'wt-live@@alive-1'
    state.ptyIdsByTabId[liveTabId] = [livePtyId]
    state.terminalLayoutsByTabId[liveTabId] = {
      root: { type: 'leaf', leafId: 'leaf-1' },
      activeLeafId: 'leaf-1',
      expandedLeafId: null,
      ptyIdsByLeafId: { 'leaf-1': livePtyId }
    }
    const liveIsUnbound = isUnboundRestoredTerminalTab(
      { id: liveTabId, ptyId: livePtyId, restoredFromSession: true },
      state
    )

    return {
      mountedIdleCount,
      unchangedOwnerVisits,
      unchangedLookups,
      unchangedBucketReads,
      changedOnUnchangedRender,
      emptySwitchOwnerVisits,
      emptySwitchLookups,
      emptySwitchBucketReads,
      changedOnTabClose,
      closeOwnerVisits,
      closeLookups,
      closeBucketReads,
      closedTabPruned,
      changedOnOwnershipMutation,
      ownershipMutationOwnerVisits,
      ownershipMutationBucketReads,
      staleOwnershipTabPruned,
      changedOnUnannotatedClose,
      unannotatedClosePruned,
      admittedOnFirstView,
      liveIsUnbound
    }
  }

  const atN = await simulateWorkspaceVisits(20)
  const at10N = await simulateWorkspaceVisits(200)

  expect(atN.mountedIdleCount).toBe(0)
  expect(at10N.mountedIdleCount).toBe(0)
  expect(atN.unchangedOwnerVisits).toBe(0)
  expect(at10N.unchangedOwnerVisits).toBe(0)
  expect(atN.unchangedLookups).toBe(0)
  expect(at10N.unchangedLookups).toBe(0)
  expect(atN.unchangedBucketReads).toBe(0)
  expect(at10N.unchangedBucketReads).toBe(0)
  expect(atN.changedOnUnchangedRender).toBe(false)
  expect(at10N.changedOnUnchangedRender).toBe(false)
  expect(atN.emptySwitchOwnerVisits).toBe(0)
  expect(at10N.emptySwitchOwnerVisits).toBe(0)
  expect(atN.emptySwitchLookups).toBe(0)
  expect(at10N.emptySwitchLookups).toBe(0)
  expect(atN.emptySwitchBucketReads).toBe(0)
  expect(at10N.emptySwitchBucketReads).toBe(0)
  expect(atN.changedOnTabClose).toBe(true)
  expect(at10N.changedOnTabClose).toBe(true)
  expect(atN.closeOwnerVisits).toBe(0)
  expect(at10N.closeOwnerVisits).toBe(0)
  expect(atN.closeLookups).toBe(2)
  expect(at10N.closeLookups).toBe(2)
  expect(atN.closeBucketReads).toBe(1)
  expect(at10N.closeBucketReads).toBe(1)
  expect(atN.closedTabPruned).toBe(true)
  expect(at10N.closedTabPruned).toBe(true)
  expect(atN.changedOnOwnershipMutation).toBe(true)
  expect(at10N.changedOnOwnershipMutation).toBe(true)
  expect(atN.ownershipMutationOwnerVisits).toBe(0)
  expect(at10N.ownershipMutationOwnerVisits).toBe(0)
  expect(atN.ownershipMutationBucketReads).toBe(1)
  expect(at10N.ownershipMutationBucketReads).toBe(1)
  expect(atN.staleOwnershipTabPruned).toBe(true)
  expect(at10N.staleOwnershipTabPruned).toBe(true)
  expect(atN.changedOnUnannotatedClose).toBe(true)
  expect(at10N.changedOnUnannotatedClose).toBe(true)
  expect(atN.unannotatedClosePruned).toBe(true)
  expect(at10N.unannotatedClosePruned).toBe(true)
  expect(atN.admittedOnFirstView).toBe(true)
  expect(at10N.admittedOnFirstView).toBe(true)
  expect(atN.liveIsUnbound).toBe(false)
  expect(at10N.liveIsUnbound).toBe(false)
})

it('preserves addressed record provenance through worktree tab bucket projection so localized closes avoid full owner scans', () => {
  const projection = createWorktreeTabBucketProjection<{ id: string }, { id: string }>({
    projectTab: (tab) => tab,
    isSameProjectedTab: (previous, next) => previous.id === next.id
  })
  const initialSource: Record<string, { id: string }[]> = {}
  const restrictions = new CountingBackgroundMountTabOwners()
  const deferred = new CountingBackgroundMountTabOwners()
  const mounted = new Set<string>()
  for (let i = 0; i < 40; i++) {
    const worktreeId = `wt-${i}`
    initialSource[worktreeId] = [{ id: `tab-${i}` }]
    restrictions.set(worktreeId, new Set())
    deferred.set(worktreeId, new Set([`tab-${i}`]))
    mounted.add(worktreeId)
  }
  const initialProjected = projection.project(initialSource)
  pruneClosedBackgroundMountTabs(restrictions, mounted, initialProjected, deferred)

  const afterCloseSource = replaceTabBuckets<{ id: string }>(initialSource, [['wt-5', []]])
  const afterCloseProjected = projection.project(afterCloseSource)

  restrictions.resetCounts()
  deferred.resetCounts()
  const changed = pruneClosedBackgroundMountTabs(
    restrictions,
    mounted,
    afterCloseProjected,
    deferred
  )

  expect(changed).toBe(true)
  expect(restrictions.ownerVisits + deferred.ownerVisits).toBe(0)
  expect(restrictions.lookups + deferred.lookups).toBe(2)
  expect(restrictions.has('wt-5')).toBe(false)
  expect(deferred.has('wt-5')).toBe(false)
  expect(restrictions.size).toBe(39)
})
