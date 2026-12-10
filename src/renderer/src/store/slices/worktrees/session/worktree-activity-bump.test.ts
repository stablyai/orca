// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import { rankWorktreesForSort } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import type { WorkspaceSortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import { sameStructuredAgentSessionOwnerInputs } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import {
  selectWorkspaceLastActivityAt,
  withWorkspaceActivityStamps
} from './workspace-activity-stamps'
import { noteWorktreeAgentActivity } from './worktree-agent-activity'

function makeLocalRepo(id: string, displayName: string): Repo {
  return {
    id,
    path: `/${id}`,
    displayName,
    badgeColor: '#000000',
    addedAt: 1_000,
    executionHostId: 'local'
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

describe('bumpWorktreeActivity', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps worktreesByRepo, detectedWorktreesByRepo, sortEpoch, and projection inputs stable on active-workspace terminal bind while persisting to main', () => {
    vi.useFakeTimers()
    vi.setSystemTime(50_000)
    const { updateMeta, restore } = stubUpdateMeta()
    try {
      const wtA = makeWorktree({ id: 'repo-1::/a', repoId: 'repo-1', lastActivityAt: 1_000 })
      const wtB = makeWorktree({ id: 'repo-1::/b', repoId: 'repo-1', lastActivityAt: 2_000 })
      const store = createTestStore()
      store.setState({
        activeWorktreeId: wtA.id,
        repos: [makeLocalRepo('repo-1', 'Repo One')],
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

      expect(after.worktreesByRepo).toBe(before.worktreesByRepo)
      expect(after.detectedWorktreesByRepo).toBe(before.detectedWorktreesByRepo)
      expect(after.sortEpoch).toBe(before.sortEpoch)
      expect(after.settledSortEpoch).toBe(before.settledSortEpoch)
      expect(sameStructuredAgentSessionOwnerInputs(after, before)).toBe(true)
      expect(selectWorkspaceLastActivityAt(after.worktreeActivityStamps, wtA)).toBe(50_000)
      expect(updateMeta).toHaveBeenCalledWith({
        worktreeId: wtA.id,
        updates: { lastActivityAt: 50_000 }
      })
    } finally {
      restore()
    }
  })

  it('stamps unlisted detected checkouts without cloning detectedWorktreesByRepo or bumping sortEpoch', () => {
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
        repos: [makeLocalRepo('repo-1', 'Repo One')],
        worktreesByRepo: { 'repo-1': [listed] },
        detectedWorktreesByRepo: makeDetectedCatalog('repo-1', [
          asDetected(listed, true),
          asDetected(unlisted, false)
        ])
      })

      const before = store.getState()
      before.bumpWorktreeActivity(unlisted.id)
      const after = store.getState()

      expect(after.worktreesByRepo).toBe(before.worktreesByRepo)
      expect(after.detectedWorktreesByRepo).toBe(before.detectedWorktreesByRepo)
      expect(after.sortEpoch).toBe(before.sortEpoch)
      expect(selectWorkspaceLastActivityAt(after.worktreeActivityStamps, unlisted)).toBe(100_000)
      expect(updateMeta).toHaveBeenCalledWith({
        worktreeId: unlisted.id,
        updates: { lastActivityAt: 100_000 }
      })

      // Throttle reads the live stamp for unlisted checkouts so repeated agent activity is a no-op.
      updateMeta.mockClear()
      noteWorktreeAgentActivity(after, unlisted.id)
      expect(store.getState()).toBe(after)
      expect(updateMeta).not.toHaveBeenCalled()

      // Removing the unlisted checkout retires its stamp on subsequent writes.
      store.setState({
        detectedWorktreesByRepo: makeDetectedCatalog('repo-1', [asDetected(listed, true)])
      })
      vi.setSystemTime(200_000)
      store.getState().bumpWorktreeActivity(listed.id)
      expect(store.getState().worktreeActivityStamps.table.byKey.size).toBe(1)
    } finally {
      restore()
    }
  })

  it('matches full materialized lastActivityAt sorting across all sort modes after held active and inactive bumps', () => {
    vi.useFakeTimers()
    const { restore } = stubUpdateMeta()
    try {
      const wtA = makeWorktree({
        id: 'repo-1::/a',
        repoId: 'repo-1',
        displayName: 'Alpha',
        lastActivityAt: 1_000,
        manualOrder: 10
      })
      const wtB = makeWorktree({
        id: 'repo-1::/b',
        repoId: 'repo-1',
        displayName: 'Beta',
        lastActivityAt: 2_000,
        manualOrder: 30
      })
      const wtC = makeWorktree({
        id: 'repo-2::/c',
        repoId: 'repo-2',
        displayName: 'Gamma',
        lastActivityAt: 3_000,
        manualOrder: 20
      })
      const store = createTestStore()
      store.setState({
        activeWorktreeId: wtA.id,
        repos: [makeLocalRepo('repo-1', 'Repo One'), makeLocalRepo('repo-2', 'Repo Two')],
        worktreesByRepo: { 'repo-1': [wtA, wtB], 'repo-2': [wtC] },
        detectedWorktreesByRepo: {
          ...makeDetectedCatalog('repo-1', [asDetected(wtA), asDetected(wtB)]),
          ...makeDetectedCatalog('repo-2', [asDetected(wtC)])
        }
      })

      // Bump active wtA to 5_000 (held: sortEpoch unchanged).
      vi.setSystemTime(5_000)
      const epochBeforeActive = store.getState().sortEpoch
      store.getState().bumpWorktreeActivity(wtA.id)
      expect(store.getState().sortEpoch).toBe(epochBeforeActive)

      // Later bump inactive wtB to 4_500 (sortEpoch increments; detectedWorktreesByRepo stays untouched).
      vi.setSystemTime(4_500)
      const detectedBeforeInactive = store.getState().detectedWorktreesByRepo
      store.getState().bumpWorktreeActivity(wtB.id)
      expect(store.getState().sortEpoch).toBe(epochBeforeActive + 1)
      expect(store.getState().detectedWorktreesByRepo).toBe(detectedBeforeInactive)

      const state = store.getState()
      const repoMap = new Map([
        ['repo-1', { displayName: 'Repo One' }],
        ['repo-2', { displayName: 'Repo Two' }]
      ])
      const now = 6_000
      const stamped = withWorkspaceActivityStamps([wtA, wtB, wtC], state)
      const materialized = [
        { ...wtA, lastActivityAt: 5_000 },
        { ...wtB, lastActivityAt: 4_500 },
        wtC
      ]
      const sources = {
        tabsByWorktree: state.tabsByWorktree,
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
        ptyIdsByTabId: state.ptyIdsByTabId,
        migrationUnsupportedByPtyId: state.migrationUnsupportedByPtyId,
        terminalLayoutsByTabId: state.terminalLayoutsByTabId
      }

      const sortModes: WorkspaceSortBy[] = ['recent', 'smart', 'name', 'repo', 'manual']
      for (const sortBy of sortModes) {
        const fromStamps = rankWorktreesForSort({
          worktrees: stamped,
          sortBy,
          latched: false,
          repoMap,
          now,
          sources
        }).sorted.map((w) => w.id)
        const fromMaterialized = rankWorktreesForSort({
          worktrees: materialized,
          sortBy,
          latched: false,
          repoMap,
          now,
          sources
        }).sorted.map((w) => w.id)
        expect(fromStamps).toEqual(fromMaterialized)
      }

      // Specifically verify held active bump ranked wtA ahead of wtB and wtC in Recent.
      const recentOrder = rankWorktreesForSort({
        worktrees: stamped,
        sortBy: 'recent',
        latched: false,
        repoMap,
        now,
        sources
      }).sorted.map((w) => w.id)
      expect(recentOrder).toEqual([wtA.id, wtB.id, wtC.id])
    } finally {
      restore()
    }
  })
})
