import { afterEach, expect, it } from 'vitest'
import {
  clearTerminalProviderGoneSessions,
  probeTerminalProviderGoneSessions
} from '../provider-snapshots/terminal-provider-gone-sessions'
import {
  planColdActivationTabDeferral,
  revealActivationDeferredTabs,
  shouldMountBackgroundWorktreeTab
} from './background-terminal-worktree-mount'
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
      const isDeferrable = isUnboundRestoredTerminalTab(tab, state)
      planColdActivationTabDeferral({
        restrictions,
        deferredMountTabIdsByWorktree: deferred,
        worktreeId,
        allTabIds: [tabId],
        isTabLive: () => false,
        isTabDeferrable: () => isDeferrable,
        immediateTabIds: new Set()
      })
      if (shouldMountBackgroundWorktreeTab(restrictions.get(worktreeId) ?? null, tabId)) {
        mountedIdleCount += 1
      }
    }

    // First view of a deferred tab admits it immediately so the shell starts.
    revealActivationDeferredTabs({
      restrictions,
      deferredMountTabIdsByWorktree: deferred,
      worktreeId: 'wt-0',
      allTabIds: ['tab-0'],
      immediateTabIds: new Set(['tab-0'])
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

    return { mountedIdleCount, admittedOnFirstView, liveIsUnbound }
  }

  const atN = await simulateWorkspaceVisits(20)
  const at10N = await simulateWorkspaceVisits(200)

  expect(atN.mountedIdleCount).toBe(0)
  expect(at10N.mountedIdleCount).toBe(0)
  expect(atN.admittedOnFirstView).toBe(true)
  expect(at10N.admittedOnFirstView).toBe(true)
  expect(atN.liveIsUnbound).toBe(false)
  expect(at10N.liveIsUnbound).toBe(false)
})
