import { expect, it } from 'vitest'
import {
  BackgroundMountTabOwners,
  planColdActivationTabDeferral,
  pruneClosedBackgroundMountTabs,
  revealActivationDeferredTabs,
  shouldMountBackgroundWorktreeTab
} from './background-terminal-worktree-mount'

it('admits a tab created after the last deferred tab of an activation closes', () => {
  const restrictions = new BackgroundMountTabOwners()
  const deferred = new BackgroundMountTabOwners()
  const mountedWorktreeIds = new Set(['wt'])
  // Activation defers the only tab: a restored tab with no live PTY that is not on screen.
  planColdActivationTabDeferral({
    restrictions,
    deferredMountTabIdsByWorktree: deferred,
    worktreeId: 'wt',
    allTabIds: ['stale'],
    isTabLive: () => false,
    isTabDeferrable: () => true,
    immediateTabIds: new Set()
  })
  expect(restrictions.get('wt')).toEqual(new Set())

  // Same-worktree pass after the stale tab is closed, in the order applyTerminalColdActivation runs.
  revealActivationDeferredTabs({
    restrictions,
    deferredMountTabIdsByWorktree: deferred,
    worktreeId: 'wt',
    allTabIds: [],
    immediateTabIds: new Set()
  })
  pruneClosedBackgroundMountTabs(restrictions, mountedWorktreeIds, { wt: [] }, deferred)

  // Next pass: a new visible tab (for example a quick command) appears in the same worktree.
  revealActivationDeferredTabs({
    restrictions,
    deferredMountTabIdsByWorktree: deferred,
    worktreeId: 'wt',
    allTabIds: ['created'],
    immediateTabIds: new Set(['created'])
  })
  pruneClosedBackgroundMountTabs(
    restrictions,
    mountedWorktreeIds,
    { wt: [{ id: 'created' }] },
    deferred
  )

  expect(shouldMountBackgroundWorktreeTab(restrictions.get('wt') ?? null, 'created')).toBe(true)
})
