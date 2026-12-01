import { afterEach, expect, it } from 'vitest'
import {
  clearTerminalProviderGoneSessions,
  probeTerminalProviderGoneSessions
} from '../provider-snapshots/terminal-provider-gone-sessions'
import {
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

// Guards #51151 / item 287: visiting N or 10N workspaces with restored gone-PTY terminal tabs
// must defer mounting all hidden never-viewed tabs while leaving live-PTY tabs attached and
// mounting a deferred tab immediately on first view.
it('defers never-viewed restored tabs with gone PTYs across N and 10N workspaces while keeping live tabs mounted and admitting on first view', async () => {
  const simulateWorkspaceVisits = async (count: number) => {
    clearTerminalProviderGoneSessions()
    const goneIds = Array.from({ length: count }, (_, i) => `wt-${i}@@gone-${i}`)
    await probeTerminalProviderGoneSessions(goneIds, async (ids) => ids)

    const restrictions = new Map<string, ReadonlySet<string>>()
    const deferred = new Map<string, ReadonlySet<string>>()
    const mountedWorktreeIds = new Set<string>()
    const rawTabsByWorktree: Record<string, readonly { id: string }[]> = {}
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

    // Prime the prune cache, then confirm unchanged renders read zero buckets across retained workspaces.
    let bucketReads = 0
    const trackedTabsByWorktree = new Proxy(rawTabsByWorktree, {
      get(target, prop) {
        if (typeof prop === 'string') {
          bucketReads += 1
          return target[prop]
        }
        return undefined
      }
    })
    pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      trackedTabsByWorktree,
      deferred
    )
    bucketReads = 0
    const changedOnUnchangedRender = pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      trackedTabsByWorktree,
      deferred
    )
    const unchangedBucketReads = bucketReads

    // Closing one tab updates only that owner while preserving other deferred workspaces.
    const afterCloseTabs = { ...rawTabsByWorktree, 'wt-1': [] }
    const changedOnTabClose = pruneClosedBackgroundMountTabs(
      restrictions,
      mountedWorktreeIds,
      afterCloseTabs,
      deferred
    )
    const closedTabPruned = !restrictions.has('wt-1') && !deferred.has('wt-1')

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
      unchangedBucketReads,
      changedOnUnchangedRender,
      changedOnTabClose,
      closedTabPruned,
      admittedOnFirstView,
      liveIsUnbound
    }
  }

  const atN = await simulateWorkspaceVisits(20)
  const at10N = await simulateWorkspaceVisits(200)

  expect(atN.mountedIdleCount).toBe(0)
  expect(at10N.mountedIdleCount).toBe(0)
  expect(atN.unchangedBucketReads).toBe(0)
  expect(at10N.unchangedBucketReads).toBe(0)
  expect(atN.changedOnUnchangedRender).toBe(false)
  expect(at10N.changedOnUnchangedRender).toBe(false)
  expect(atN.changedOnTabClose).toBe(true)
  expect(at10N.changedOnTabClose).toBe(true)
  expect(atN.closedTabPruned).toBe(true)
  expect(at10N.closedTabPruned).toBe(true)
  expect(atN.admittedOnFirstView).toBe(true)
  expect(at10N.admittedOnFirstView).toBe(true)
  expect(atN.liveIsUnbound).toBe(false)
  expect(at10N.liveIsUnbound).toBe(false)
})
