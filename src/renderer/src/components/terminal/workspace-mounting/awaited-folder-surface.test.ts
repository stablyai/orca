import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { makeTab } from '../../../store/terminals/testing/terminal-tab.test-fixture'
import {
  BackgroundMountTabOwners,
  shouldMountBackgroundWorktreeTab
} from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { MountedTerminalWorktrees } from '@/store/terminals/mounting/split-group-mount'
import type { StartupTerminalTabHold } from './startup-terminal-tab-hold'
import { applyTerminalColdActivation } from './terminal-cold-activation'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'
import { projectWorkspaceSurfaces } from './workspace-surface-projection'

describe('awaited paired folder surface', () => {
  it('projects an awaited folder once with an empty path, replacing a local twin and appending last', () => {
    const twinId = '22222222-3333-4444-8555-666666666666'
    const twinKey = folderWorkspaceKey(twinId)
    const otherId = '11111111-3333-4444-8555-666666666666'
    const otherKey = folderWorkspaceKey(otherId)
    const awaitedId = '33333333-3333-4444-8555-666666666666'
    const awaitedKey = folderWorkspaceKey(awaitedId)
    const worktreesById = new Map([['repo::/wt', { path: '/wt' }]])
    const folderWorkspaces: {
      id: string
      folderPath: string
      connectionId: null
      executionHostId: ExecutionHostId
    }[] = [
      {
        id: otherId,
        folderPath: '/local/other',
        connectionId: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        id: twinId,
        folderPath: '/local/twin',
        connectionId: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    ]

    expect(
      projectWorkspaceSurfaces({
        worktreesById,
        folderWorkspaces,
        activeWorkspaceId: twinKey,
        activeWorkspaceResolvedHostId: 'runtime:paired-box',
        awaitedFolderId: twinKey
      })
    ).toEqual([
      { id: 'repo::/wt', path: '/wt' },
      { id: otherKey, path: '/local/other' },
      { id: twinKey, path: '' }
    ])

    expect(
      projectWorkspaceSurfaces({
        worktreesById,
        folderWorkspaces,
        activeWorkspaceId: awaitedKey,
        activeWorkspaceResolvedHostId: 'runtime:paired-box',
        awaitedFolderId: awaitedKey
      })
    ).toEqual([
      { id: 'repo::/wt', path: '/wt' },
      { id: otherKey, path: '/local/other' },
      { id: twinKey, path: '/local/twin' },
      { id: awaitedKey, path: '' }
    ])
  })

  it('holds existing and new terminal tabs while a folder is awaited until the server answers', () => {
    const awaitedKey = folderWorkspaceKey('33333333-3333-4444-8555-666666666666')
    const restrictions = new BackgroundMountTabOwners()
    const deferred = new BackgroundMountTabOwners()
    const mountedWorktreeIds = new MountedTerminalWorktrees()
    const startupTerminalTabHoldRef: { current: StartupTerminalTabHold | null } = { current: null }
    const restoredTab = makeTab({ id: 'tab-restored', worktreeId: awaitedKey })
    const newTab = makeTab({ id: 'tab-new', worktreeId: awaitedKey, sortOrder: 1 })
    const run = (awaitedFolderId: string | null, tabs = [restoredTab]) => {
      const controller = {
        activationDeferralPlanRevisionRef: { current: 0 },
        activationDeferredMountTabIdsByWorktreeRef: { current: deferred },
        activeGroupIdByWorktree: {},
        activeTabId: tabs.at(-1)?.id ?? null,
        activeTabIdByWorktree: {},
        activeWorktreeDeferralHostId: 'runtime:paired-box',
        activityTerminalPortals: [],
        awaitedFolderId,
        backgroundMountTabIdsByWorktreeRef: { current: restrictions },
        effectiveParkedTerminalWorktreeIds: new Set(),
        groupsByWorktree: {},
        hydrationSucceeded: true,
        lastActivationWorktreeIdRef: { current: null },
        layoutByWorktree: {},
        mountedWorktreeIdsRef: { current: mountedWorktreeIds },
        pairedRuntimeParkingEnvironmentIds: new Set(),
        pendingStartupByTabId: {},
        probeHoldsByWorktreeRef: { current: new Map() },
        renderedActiveWorktreeId: awaitedKey,
        startupTerminalTabHoldRef,
        startupWorktreeRefreshCompleted: true,
        tabsByWorktree: { [awaitedKey]: tabs },
        terminalParkingEnabled: false,
        terminalTitleSnapshotAuthorityEnabled: false,
        workspaceSessionReady: true,
        workspaceSurfaceIds: [awaitedKey],
        workspaceSurfaceIdSet: new Set([awaitedKey])
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: passes every TerminalParkingFoundation field read by applyTerminalColdActivation with terminalParkingEnabled false and empty probe holds.
      return applyTerminalColdActivation(controller as unknown as TerminalParkingFoundation)
    }

    const initial = run(awaitedKey, [restoredTab])
    expect(initial.startupTerminalTabHold).toEqual({
      worktreeId: awaitedKey,
      heldTabIds: new Set(['tab-restored'])
    })
    expect(
      shouldMountBackgroundWorktreeTab(restrictions.get(awaitedKey) ?? null, 'tab-restored')
    ).toBe(false)

    const afterNewTab = run(awaitedKey, [restoredTab, newTab])
    expect(afterNewTab.startupTerminalTabHold).toEqual({
      worktreeId: awaitedKey,
      heldTabIds: new Set(['tab-restored', 'tab-new'])
    })
    expect(shouldMountBackgroundWorktreeTab(restrictions.get(awaitedKey) ?? null, 'tab-new')).toBe(
      false
    )

    const afterServerAnswers = run(null, [restoredTab, newTab])
    expect(afterServerAnswers.startupTerminalTabHold).toBeNull()
    expect(shouldMountBackgroundWorktreeTab(restrictions.get(awaitedKey) ?? null, 'tab-new')).toBe(
      true
    )
  })
})
