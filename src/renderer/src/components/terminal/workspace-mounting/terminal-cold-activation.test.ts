import { expect, it } from 'vitest'
import { applyTerminalColdActivation } from './terminal-cold-activation'
import {
  BackgroundMountTabOwners,
  shouldMountBackgroundWorktreeTab
} from './background-terminal-worktree-mount'

it('admits only anchored tabs on a cold workspace without narrowing live workspaces', () => {
  const restrictions = new BackgroundMountTabOwners()
  restrictions.set('restricted', new Set(['already-allowed']))
  const mounted = new Set(['live', 'restricted'])
  const targets = [
    ['cold', 'first'],
    ['cold', 'second'],
    ['live', 'first'],
    ['restricted', 'first']
  ].map(([worktreeId, tabId]) => ({
    slotId: `${worktreeId}-${tabId}`,
    requestToken: tabId,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Cold admission reads the target's workspace and tab IDs only; it never accesses the DOM target.
    target: {} as HTMLElement,
    worktreeId,
    tabId,
    paneKey: null,
    active: false,
    anchor: { groupId: tabId, visible: true, onFocus: () => {} }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Inactive activation reads only these supplied refs and catalogs; no UI actions or active-worktree fields are reached.
  const controller = {
    renderedActiveWorktreeId: null,
    startupTerminalTabHoldRef: { current: null },
    lastActivationWorktreeIdRef: { current: null },
    activationDeferralPlanRevisionRef: { current: 0 },
    activationDeferredMountTabIdsByWorktreeRef: { current: new BackgroundMountTabOwners() },
    backgroundMountTabIdsByWorktreeRef: { current: restrictions },
    mountedWorktreeIdsRef: { current: mounted },
    tabsByWorktree: {
      cold: [{ id: 'first' }, { id: 'second' }, { id: 'hidden' }],
      live: [{ id: 'first' }, { id: 'hidden' }],
      restricted: [{ id: 'first' }, { id: 'already-allowed' }]
    },
    activityTerminalPortals: targets,
    workspaceSurfaceIds: ['cold', 'live', 'restricted'],
    workspaceSurfaceIdSet: new Set(['cold', 'live', 'restricted']),
    layoutByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {}
  } as unknown as Parameters<typeof applyTerminalColdActivation>[0]

  applyTerminalColdActivation(controller)
  expect(shouldMountBackgroundWorktreeTab(restrictions.get('cold') ?? null, 'hidden')).toBe(false)
  expect([...(restrictions.get('cold') ?? [])]).toEqual(['first', 'second'])
  expect(restrictions.has('live')).toBe(false)
  expect([...(restrictions.get('restricted') ?? [])]).toEqual(['already-allowed', 'first'])
})
