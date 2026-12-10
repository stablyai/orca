// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { rankWorktreesForSort } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { WorkspaceSortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import { computeVisibleWorktrees } from '@/components/sidebar/worktree-list/listing/compute-visible-worktrees'
import { computeRenderedSidebarWorktrees } from '@/components/sidebar/worktree-list/listing/rendered-sidebar-worktree-order'
import { getIndexedAllWorktrees } from '../listing/worktree-catalog-index'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import {
  NO_ACTIVITY_STAMPS,
  selectWorkspaceLastActivityAt,
  withWorkspaceActivityStamps
} from './workspace-activity-stamps'
import { noteWorktreeAgentActivity } from './worktree-agent-activity'

function makeRepo(
  id: string,
  displayName: string,
  executionHostId: Repo['executionHostId'] = 'local'
): Repo {
  return {
    id,
    path: `/${id}`,
    displayName,
    badgeColor: '#000000',
    addedAt: 1_000,
    executionHostId
  }
}

function asDetected(worktree: Worktree, visible = true): DetectedWorktree {
  return {
    ...worktree,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible
  }
}

function makeDetectedCatalog(repoId: string, worktrees: DetectedWorktree[]) {
  return {
    [repoId]: {
      repoId,
      authoritative: true,
      source: 'git' as const,
      worktrees
    }
  }
}

function stubUpdateMeta() {
  const updateMeta = vi.fn().mockResolvedValue(null)
  const previousApi: unknown = Reflect.get(window, 'api')
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...(typeof previousApi === 'object' && previousApi !== null ? previousApi : {}),
      worktrees: {
        updateMeta
      }
    }
  })
  return {
    updateMeta,
    restore: () => {
      if (previousApi === undefined) {
        Reflect.deleteProperty(window, 'api')
      } else {
        Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
      }
    }
  }
}

function computeFullSidebarOrder(args: {
  state: ReturnType<ReturnType<typeof createTestStore>['getState']>
  sortBy: WorkspaceSortBy
  groupBy: WorktreeGroupBy
  now: number
  useStamps: boolean
}): string[] {
  const { state, sortBy, groupBy, now, useStamps } = args
  const repoMap = new Map(state.repos.map((repo) => [repo.id, repo]))
  const liveWorktrees = getIndexedAllWorktrees(state.worktreesByRepo).filter(
    (worktree) => !worktree.isArchived
  )
  const rankedInput = useStamps
    ? withWorkspaceActivityStamps(liveWorktrees, state)
    : withWorkspaceActivityStamps(liveWorktrees, {
        worktreeActivityStamps: NO_ACTIVITY_STAMPS,
        folderActivityStamps: NO_ACTIVITY_STAMPS
      })
  const ranking = rankWorktreesForSort({
    worktrees: rankedInput,
    sortBy,
    latched: false,
    repoMap,
    now,
    sources: {
      tabsByWorktree: state.tabsByWorktree,
      agentStatusByPaneKey: state.agentStatusByPaneKey,
      runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
      ptyIdsByTabId: state.ptyIdsByTabId,
      migrationUnsupportedByPtyId: state.migrationUnsupportedByPtyId,
      terminalLayoutsByTabId: state.terminalLayoutsByTabId,
      attentionForWorktree: (worktree, currentNow) =>
        state.agentStatusByPaneKey.projection.attention(
          worktree.id,
          worktree.lastActivityAt,
          currentNow
        ),
      hasFreshAttributedStatus: () => state.agentStatusByPaneKey.projection.hasFreshEvidence()
    }
  })
  const sortedIds = ranking.sorted.map(getWorktreeHostIdentity)
  const visibleWorktrees = computeVisibleWorktrees(state.worktreesByRepo, sortedIds, {
    filterRepoIds: [],
    showSleepingWorkspaces: true,
    tabsByWorktree: null,
    ptyIdsByTabId: null,
    browserTabsByWorktree: null,
    worktreeIdsWithLiveAgent: new Set(),
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    pairedDeviceIdsByEnvironment: new Map(),
    repoMap,
    hiddenProjects: NO_HIDDEN_PROJECTS,
    defaultHostId: 'local',
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: null,
    worktreeLineageById: state.worktreeLineageById,
    sortedByHostIdentity: true
  })
  const viewState = { ...state, sortBy, groupBy }
  return computeRenderedSidebarWorktrees(viewState, new Map(), visibleWorktrees).map(
    getWorktreeHostIdentity
  )
}

describe('bumpWorktreeActivity', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds sortEpoch on active-workspace terminal bind while persisting lastActivityAt to main', () => {
    vi.useFakeTimers()
    vi.setSystemTime(50_000)
    const { updateMeta, restore } = stubUpdateMeta()
    try {
      const wtA = makeWorktree({ id: 'repo-1::/a', repoId: 'repo-1', lastActivityAt: 1_000 })
      const wtB = makeWorktree({ id: 'repo-1::/b', repoId: 'repo-1', lastActivityAt: 2_000 })
      const store = createTestStore()
      store.setState({
        activeWorktreeId: wtA.id,
        repos: [makeRepo('repo-1', 'Repo One')],
        worktreesByRepo: { 'repo-1': [wtA, wtB] },
        detectedWorktreesByRepo: makeDetectedCatalog('repo-1', [asDetected(wtA), asDetected(wtB)]),
        tabsByWorktree: {
          [wtA.id]: [
            {
              id: 'tab-1',
              worktreeId: wtA.id,
              title: 'zsh',
              customTitle: null,
              color: null,
              sortOrder: 0,
              ptyId: 'pty-1',
              createdAt: 1_000
            }
          ]
        },
        ptyIdsByTabId: { 'tab-1': ['pty-1'] }
      })

      const before = store.getState()
      // Binding a split PTY into an existing tab on the active worktree triggers bumpWorktreeActivity.
      before.updateTabPtyId('tab-1', 'pty-2')
      const after = store.getState()

      expect(after.sortEpoch).toBe(before.sortEpoch)
      expect(after.settledSortEpoch).toBe(before.settledSortEpoch)
      expect(selectWorkspaceLastActivityAt(after.worktreeActivityStamps, wtA)).toBe(50_000)
      expect(updateMeta).toHaveBeenCalledWith({
        worktreeId: wtA.id,
        updates: { lastActivityAt: 50_000 }
      })
    } finally {
      restore()
    }
  })

  it('stamps unlisted detected checkouts in worktreeActivityStamps, throttles agent activity, skips sortEpoch, and retires on removal', () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
    const { updateMeta, restore } = stubUpdateMeta()
    try {
      const listed = makeWorktree({
        id: 'repo-1::/listed',
        repoId: 'repo-1',
        lastActivityAt: 1_000
      })
      const unlisted = makeWorktree({
        id: 'repo-1::/unlisted',
        repoId: 'repo-1',
        lastActivityAt: 1_000
      })
      const store = createTestStore()
      store.setState({
        activeWorktreeId: listed.id,
        repos: [makeRepo('repo-1', 'Repo One')],
        worktreesByRepo: { 'repo-1': [listed] },
        detectedWorktreesByRepo: makeDetectedCatalog('repo-1', [
          asDetected(listed, true),
          asDetected(unlisted, false)
        ])
      })

      const before = store.getState()
      before.bumpWorktreeActivity(unlisted.id)
      const after = store.getState()

      expect(after.sortEpoch).toBe(before.sortEpoch)
      expect(selectWorkspaceLastActivityAt(after.worktreeActivityStamps, unlisted)).toBe(100_000)
      expect(updateMeta).toHaveBeenCalledWith({
        worktreeId: unlisted.id,
        updates: { lastActivityAt: 100_000 }
      })

      // Throttle reads the live stamp for unlisted checkouts so repeated agent activity does not re-persist.
      updateMeta.mockClear()
      noteWorktreeAgentActivity(after, unlisted.id)
      expect(updateMeta).not.toHaveBeenCalled()

      // Removing the unlisted checkout retires its stamp so readers fall back to the record timestamp.
      store.setState({
        detectedWorktreesByRepo: makeDetectedCatalog('repo-1', [asDetected(listed, true)])
      })
      vi.setSystemTime(200_000)
      store.getState().bumpWorktreeActivity(listed.id)
      expect(selectWorkspaceLastActivityAt(store.getState().worktreeActivityStamps, unlisted)).toBe(
        unlisted.lastActivityAt
      )
    } finally {
      restore()
    }
  })

  it('matches full recompute sidebar order across sort modes and active, inactive, remote, twin, and detected-only bumps', () => {
    vi.useFakeTimers()
    const { restore } = stubUpdateMeta()
    try {
      const activeLocal = makeWorktree({
        id: 'repo-1::/alpha',
        repoId: 'repo-1',
        hostId: 'local',
        displayName: 'Alpha',
        lastActivityAt: 1_000,
        manualOrder: 10
      })
      const inactiveLocal = makeWorktree({
        id: 'repo-1::/beta',
        repoId: 'repo-1',
        hostId: 'local',
        displayName: 'Beta',
        lastActivityAt: 2_000,
        manualOrder: 40
      })
      const remoteOnly = makeWorktree({
        id: 'repo-2::/gamma',
        repoId: 'repo-2',
        hostId: 'ssh:box',
        displayName: 'Gamma',
        lastActivityAt: 3_000,
        manualOrder: 20
      })
      const twinLocal = makeWorktree({
        id: 'repo-2::/twin',
        repoId: 'repo-2',
        hostId: 'local',
        displayName: 'Twin Local',
        lastActivityAt: 1_500,
        manualOrder: 30
      })
      const twinRemote = makeWorktree({
        id: 'repo-2::/twin',
        repoId: 'repo-2',
        hostId: 'ssh:box',
        displayName: 'Twin Remote',
        lastActivityAt: 1_500,
        manualOrder: 5
      })
      const unlistedDetected = makeWorktree({
        id: 'repo-1::/unlisted',
        repoId: 'repo-1',
        hostId: 'local',
        displayName: 'Unlisted',
        lastActivityAt: 500,
        manualOrder: 99
      })

      const repos = [
        makeRepo('repo-1', 'Repo Alpha', 'local'),
        makeRepo('repo-2', 'Repo Beta', 'local'),
        makeRepo('repo-2', 'Repo Beta', 'ssh:box')
      ]
      const initialWorktreesByRepo = {
        'repo-1': [activeLocal, inactiveLocal],
        'repo-2': [remoteOnly, twinLocal, twinRemote]
      }
      const initialDetectedByRepo = {
        ...makeDetectedCatalog('repo-1', [
          asDetected(activeLocal, true),
          asDetected(inactiveLocal, true),
          asDetected(unlistedDetected, false)
        ]),
        ...makeDetectedCatalog('repo-2', [
          asDetected(remoteOnly, true),
          asDetected(twinLocal, true),
          asDetected(twinRemote, true)
        ])
      }
      const initialTabs = {
        [activeLocal.id]: [
          {
            id: 'tab-1',
            worktreeId: activeLocal.id,
            title: 'zsh',
            customTitle: null,
            color: null,
            sortOrder: 0,
            ptyId: 'pty-1',
            createdAt: 1_000
          }
        ]
      }

      const store = createTestStore()
      store.setState({
        activeWorktreeId: activeLocal.id,
        repos,
        worktreesByRepo: initialWorktreesByRepo,
        detectedWorktreesByRepo: initialDetectedByRepo,
        tabsByWorktree: initialTabs,
        ptyIdsByTabId: { 'tab-1': ['pty-1'] }
      })

      const epoch0 = store.getState().sortEpoch
      // Active local split bind: held (sortEpoch unchanged), stamped at 5_000.
      vi.setSystemTime(5_000)
      store.getState().updateTabPtyId('tab-1', 'pty-2')
      expect(store.getState().sortEpoch).toBe(epoch0)

      // Unlisted detected checkout bump: not a sidebar row (sortEpoch unchanged), stamped at 5_500.
      vi.setSystemTime(5_500)
      store.getState().bumpWorktreeActivity(unlistedDetected.id)
      expect(store.getState().sortEpoch).toBe(epoch0)
      expect(
        selectWorkspaceLastActivityAt(store.getState().worktreeActivityStamps, unlistedDetected)
      ).toBe(5_500)

      // Inactive local bump: bumps sortEpoch, stamped at 4_500.
      vi.setSystemTime(4_500)
      store.getState().bumpWorktreeActivity(inactiveLocal.id)
      expect(store.getState().sortEpoch).toBe(epoch0 + 1)

      // Remote-host bump: bumps sortEpoch, stamped at 4_800.
      vi.setSystemTime(4_800)
      store.getState().bumpWorktreeActivity(remoteOnly.id)
      expect(store.getState().sortEpoch).toBe(epoch0 + 2)

      // Same-id host twin bump: stamps both local and remote copies at 4_200, bumps sortEpoch.
      vi.setSystemTime(4_200)
      store.getState().bumpWorktreeActivity(twinLocal.id)
      expect(store.getState().sortEpoch).toBe(epoch0 + 3)

      // Build an independent materialized oracle store with the exact persisted timestamps on records.
      const oracleStore = createTestStore()
      oracleStore.setState({
        activeWorktreeId: activeLocal.id,
        repos,
        worktreesByRepo: {
          'repo-1': [
            { ...activeLocal, lastActivityAt: 5_000 },
            { ...inactiveLocal, lastActivityAt: 4_500 }
          ],
          'repo-2': [
            { ...remoteOnly, lastActivityAt: 4_800 },
            { ...twinLocal, lastActivityAt: 4_200 },
            { ...twinRemote, lastActivityAt: 4_200 }
          ]
        },
        detectedWorktreesByRepo: initialDetectedByRepo,
        tabsByWorktree: initialTabs,
        ptyIdsByTabId: { 'tab-1': ['pty-1', 'pty-2'] }
      })

      const liveState = store.getState()
      const oracleState = oracleStore.getState()
      const now = 6_000
      const activeLocalId = getWorktreeHostIdentity(activeLocal)
      const inactiveLocalId = getWorktreeHostIdentity(inactiveLocal)
      const remoteOnlyId = getWorktreeHostIdentity(remoteOnly)
      const twinLocalId = getWorktreeHostIdentity(twinLocal)
      const twinRemoteId = getWorktreeHostIdentity(twinRemote)

      const expectedFlatOrder: Record<WorkspaceSortBy, string[]> = {
        recent: [activeLocalId, remoteOnlyId, inactiveLocalId, twinLocalId, twinRemoteId],
        smart: [activeLocalId, remoteOnlyId, inactiveLocalId, twinLocalId, twinRemoteId],
        name: [activeLocalId, inactiveLocalId, remoteOnlyId, twinLocalId, twinRemoteId],
        repo: [activeLocalId, inactiveLocalId, remoteOnlyId, twinLocalId, twinRemoteId],
        manual: [inactiveLocalId, twinLocalId, remoteOnlyId, activeLocalId, twinRemoteId]
      }

      const sortModes: WorkspaceSortBy[] = ['recent', 'smart', 'name', 'repo', 'manual']
      const groupModes: WorktreeGroupBy[] = ['none', 'repo']

      for (const groupBy of groupModes) {
        for (const sortBy of sortModes) {
          const fromStamps = computeFullSidebarOrder({
            state: liveState,
            sortBy,
            groupBy,
            now,
            useStamps: true
          })
          const fromMaterialized = computeFullSidebarOrder({
            state: oracleState,
            sortBy,
            groupBy,
            now,
            useStamps: false
          })
          expect(fromStamps).toEqual(fromMaterialized)
          expect(fromStamps).not.toContain(getWorktreeHostIdentity(unlistedDetected))
          if (groupBy === 'none') {
            expect(fromStamps).toEqual(expectedFlatOrder[sortBy])
          }
        }
      }
    } finally {
      restore()
    }
  })
})
