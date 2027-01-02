import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../../types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { PINNED_WEBSITES_OWNER_ID } from '#shared/browser/pinned-websites'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { noteLiveRepoCatalogApplied } from '../../../repos/saved-host-catalog-rows'
import { makeWorktree } from '../worktree.test-fixture'
import { purgeHydratedWorktrees } from './hydrated-worktree-purge'
import type { WorktreeRefreshResult } from './worktree-refresh-result'

describe('purgeHydratedWorktrees', () => {
  it('purges dead worktree and folder keys from every session map but keeps live and uncovered remote keys', () => {
    const live = 'repoA::/a/live'
    const kept = 'repoA::/a/kept'
    const staleActiveOnly = 'repoA::/a/stale-active-only'
    const staleAlias = 'repoA::/a/stale-alias'
    const uncoveredSsh = 'repo-hidden::/srv/app'
    const liveFolder = folderWorkspaceKey('live-folder')
    const deletedFolder = folderWorkspaceKey('deleted-folder')
    const purged: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hydration purge reads only the fields set here.
    const state = {
      hasHydratedWorktreePurge: false,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      repos: [{ id: 'repoA', path: '/repos/a' }],
      restoredRuntimeHostIdByWorkspaceSessionKey: {},
      folderWorkspaces: [{ id: 'live-folder' }],
      wslMovedProjects: [],
      detectedWorktreesByRepo: { repoA: { authoritative: true, worktrees: [{ id: live }] } },
      tabsByWorktree: { [live]: [], [kept]: [], [deletedFolder]: [] },
      unifiedTabsByWorktree: { [liveFolder]: [] },
      // Open pinned websites belong to no worktree, so no listing can prove them gone.
      browserTabsByWorktree: { [PINNED_WEBSITES_OWNER_ID]: [] },
      activeTabTypeByWorktree: { [live]: 'terminal', [staleActiveOnly]: 'editor' },
      contestedPrimaryHostBySessionKey: {
        [worktreeWorkspaceKey(staleAlias)]: 'local',
        [uncoveredSsh]: 'ssh:hidden-target'
      },
      purgeWorktreeTerminalState: (targets: unknown[]) => purged.push(...targets)
    } as unknown as AppState
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the purge reads only repoId, hostId and the listing result.
    const results = [
      {
        repoId: 'repoA',
        hostId: 'local',
        refresh: {
          result: { authoritative: true, worktrees: [{ id: live }], keptWorktreeIds: [kept] }
        }
      }
    ] as unknown as WorktreeRefreshResult[]

    purgeHydratedWorktrees(
      (patch) => Object.assign(state, patch),
      () => state,
      results
    )

    expect(state.hasHydratedWorktreePurge).toBe(true)
    expect(new Set(purged)).toEqual(
      new Set([deletedFolder, staleActiveOnly, staleAlias, worktreeWorkspaceKey(staleAlias)])
    )
  })

  it('reruns after hydration on subsequent authoritative listings and purges every per-worktree map while keeping uncovered remote and teammate keys', () => {
    const live = 'repoA::/a/live'
    const staleUiOnly = 'repoA::/a/stale-ui-only'
    const staleGitOnly = 'repoA::/a/stale-git-only'
    const staleVisitOnly = 'repoA::/a/stale-visit-only'
    const staleActivatedOnly = 'repoA::/a/stale-activated-only'
    const uncoveredRemoteBare = 'repo-hidden::/srv/app'
    const uncoveredRemoteVisit = `ssh:hidden-target|${uncoveredRemoteBare}`
    const teammateKey = personWorkspaceKey({
      folderWorkspaceId: 'home-1',
      botId: 'bot-1',
      accountId: 'teammate-1'
    })
    const store = createTestStore()
    seedStore(store, {
      hasHydratedWorktreePurge: true,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      repos: [
        { id: 'repoA', path: '/repos/a', displayName: 'repoA', badgeColor: '#000', addedAt: 1 }
      ],
      detectedWorktreesByRepo: {
        repoA: {
          repoId: 'repoA',
          authoritative: true,
          source: 'git',
          worktrees: [
            {
              ...makeWorktree({ id: live, repoId: 'repoA', path: '/a/live', isMainWorktree: true }),
              ownership: 'orca-managed',
              selectedCheckout: false,
              visible: true
            }
          ]
        }
      },
      notificationsMutedByWorktree: {
        [live]: true,
        [staleUiOnly]: true,
        [uncoveredRemoteBare]: true,
        [teammateKey]: true
      },
      explorerDisplayRootByWorktree: { [live]: 'worktree', [staleUiOnly]: 'repo' },
      gitStatusByWorktree: { [live]: [], [staleGitOnly]: [] },
      rightSidebarTabByWorktree: { [live]: 'explorer', [staleGitOnly]: 'source-control' },
      lastVisitedAtByWorktreeId: {
        [`local|${live}`]: 100,
        [`local|${staleVisitOnly}`]: 50,
        [uncoveredRemoteVisit]: 75,
        [`local|${teammateKey}`]: 80
      },
      everActivatedWorktreeIds: new Set([
        live,
        staleActivatedOnly,
        uncoveredRemoteBare,
        teammateKey
      ])
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the purge reads only repoId, hostId and the listing result.
    const results = [
      {
        repoId: 'repoA',
        hostId: 'local',
        refresh: { result: { authoritative: true, worktrees: [{ id: live }] } }
      }
    ] as unknown as WorktreeRefreshResult[]

    purgeHydratedWorktrees(store.setState, store.getState, results)

    const after = store.getState()
    expect(after.notificationsMutedByWorktree).toEqual({
      [live]: true,
      [uncoveredRemoteBare]: true,
      [teammateKey]: true
    })
    expect(after.explorerDisplayRootByWorktree).toEqual({ [live]: 'worktree' })
    expect(after.gitStatusByWorktree).toEqual({ [live]: [] })
    expect(after.rightSidebarTabByWorktree).toEqual({ [live]: 'explorer' })
    expect(after.lastVisitedAtByWorktreeId).toEqual({
      [`local|${live}`]: 100,
      [uncoveredRemoteVisit]: 75,
      [`local|${teammateKey}`]: 80
    })
    expect([...after.everActivatedWorktreeIds]).toEqual([live, uncoveredRemoteBare, teammateKey])

    // Second pass with no stale keys must be a no-op (zero store writes).
    const setSpy = vi.fn()
    purgeHydratedWorktrees(setSpy, store.getState, results)
    expect(setSpy).not.toHaveBeenCalled()
  })

  it('purges a deleted workspace while keeping the state of a project its paired server stopped listing', () => {
    const live = 'repoA::/a/live'
    const deleted = 'repoA::/a/deleted'
    const unlisted = 'removed::/srv/app'
    const host = toRuntimeExecutionHostId('env-1')
    const detected = {
      ...makeWorktree({ id: live, repoId: 'repoA', path: '/a/live', hostId: host }),
      ownership: 'orca-managed' as const,
      selectedCheckout: false,
      visible: true
    }
    const result: DetectedWorktreeListResult = {
      repoId: 'repoA',
      authoritative: true,
      source: 'git',
      worktrees: [detected]
    }
    const store = createTestStore()
    seedStore(store, {
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      repos: [
        {
          id: 'repoA',
          path: '/a',
          displayName: 'repoA',
          badgeColor: '#000',
          addedAt: 1,
          executionHostId: host
        }
      ],
      detectedWorktreesByRepo: { repoA: result },
      restoredRuntimeHostIdByWorkspaceSessionKey: { [live]: host, [unlisted]: host },
      activeTabTypeByWorktree: { [live]: 'terminal', [deleted]: 'terminal', [unlisted]: 'terminal' }
    })
    const purge = () =>
      purgeHydratedWorktrees(store.setState, store.getState, [
        {
          repoId: 'repoA',
          hostId: host,
          refresh: { status: 'admitted', executionHostId: host, result }
        }
      ])

    purge()
    expect(Object.keys(store.getState().activeTabTypeByWorktree)).toContain(deleted)

    noteLiveRepoCatalogApplied(store.getState, host)
    purge()
    expect(Object.keys(store.getState().activeTabTypeByWorktree)).toEqual([live, unlisted])
    expect(store.getState().restoredRuntimeHostIdByWorkspaceSessionKey[unlisted]).toBe(host)
  })

  it('keeps an open setup terminal during a full refresh and purges it once closed', () => {
    const live = 'repoA::/a/live'
    const stale = 'repoA::/a/stale'
    const installer = brandEphemeralSetupTerminalWorktreeId('account-claude-1', null)
    const onboarding = brandEphemeralSetupTerminalWorktreeId('onboarding-inline-terminal')
    const closedSetup = brandEphemeralSetupTerminalWorktreeId('account-codex-2', null)
    const makeTab = (
      id: string,
      worktreeId: string
    ): AppState['tabsByWorktree'][string][number] => ({
      id,
      ptyId: null,
      worktreeId,
      title: id,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    const installerTab = makeTab('tab-installer', installer)
    const onboardingTab = makeTab('tab-onboarding', onboarding)
    const staleTab = makeTab('tab-stale', stale)
    const store = createTestStore()
    seedStore(store, {
      hasHydratedWorktreePurge: true,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      repos: [
        { id: 'repoA', path: '/repos/a', displayName: 'repoA', badgeColor: '#000', addedAt: 1 }
      ],
      detectedWorktreesByRepo: {
        repoA: {
          repoId: 'repoA',
          authoritative: true,
          source: 'git',
          worktrees: [
            {
              ...makeWorktree({ id: live, repoId: 'repoA', path: '/a/live', isMainWorktree: true }),
              ownership: 'orca-managed',
              selectedCheckout: false,
              visible: true
            }
          ]
        }
      },
      tabsByWorktree: {
        [installer]: [installerTab],
        [onboarding]: [onboardingTab],
        [closedSetup]: [],
        [stale]: [staleTab]
      },
      activeTabTypeByWorktree: {
        [installer]: 'terminal',
        [worktreeWorkspaceKey(installer)]: 'terminal',
        [onboarding]: 'terminal',
        [closedSetup]: 'terminal',
        [stale]: 'terminal'
      }
    })
    let tabMapEnumerations = 0
    const trackedTabs = new Proxy(store.getState().tabsByWorktree, {
      ownKeys(target) {
        tabMapEnumerations += 1
        return Reflect.ownKeys(target)
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the purge reads only repoId, hostId and the listing result.
    const results = [
      {
        repoId: 'repoA',
        hostId: 'local',
        refresh: { result: { authoritative: true, worktrees: [{ id: live }] } }
      }
    ] as unknown as WorktreeRefreshResult[]

    purgeHydratedWorktrees(
      store.setState,
      () => ({ ...store.getState(), tabsByWorktree: trackedTabs }),
      results
    )

    // No extra pass over tabsByWorktree in protectedWorkspaceIds: enumerated once via getPerWorktreeRecords.
    expect(tabMapEnumerations).toBe(1)
    expect(store.getState().tabsByWorktree[installer]?.map((t) => t.id)).toEqual([installerTab.id])
    expect(store.getState().activeTabTypeByWorktree[worktreeWorkspaceKey(installer)]).toBe(
      'terminal'
    )
    expect(store.getState().tabsByWorktree[onboarding]?.map((t) => t.id)).toEqual([
      onboardingTab.id
    ])
    expect(store.getState().tabsByWorktree[stale]).toBeUndefined()
    expect(store.getState().tabsByWorktree[closedSetup]).toBeUndefined()
    expect(store.getState().activeTabTypeByWorktree[closedSetup]).toBeUndefined()

    store.setState((s) => ({ tabsByWorktree: { ...s.tabsByWorktree, [installer]: [] } }))
    purgeHydratedWorktrees(store.setState, store.getState, results)

    expect(store.getState().tabsByWorktree[installer]).toBeUndefined()
    expect(store.getState().activeTabTypeByWorktree[installer]).toBeUndefined()
    expect(
      store.getState().activeTabTypeByWorktree[worktreeWorkspaceKey(installer)]
    ).toBeUndefined()
    expect(store.getState().tabsByWorktree[onboarding]?.map((t) => t.id)).toEqual([
      onboardingTab.id
    ])
  })
})
