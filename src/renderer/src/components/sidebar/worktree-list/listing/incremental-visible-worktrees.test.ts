import { describe, expect, it } from 'vitest'
import { withoutHiddenVmWorktrees } from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import {
  indexPendingVmCheckouts,
  type PendingVmCheckoutIndex
} from '../../../../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT } from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import type { WorktreeWithInlineLineage } from '../../../../../../shared/worktree/lineage/workspace-lineage-graph'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  NO_ACTIVITY_STAMPS,
  stampWorkspaceActivity
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { computeVisibleWorktrees, type VisibleWorktreeOptions } from './compute-visible-worktrees'
import {
  advanceIncrementalVisibleWorktrees,
  type IncrementalVisibleWorktreesState
} from './incremental-visible-worktrees'

function makeRepo(id: string, displayName: string): Repo {
  return { id, path: `/repos/${id}`, displayName, badgeColor: '#000', addedAt: 0 }
}

function makeWorktree(overrides: Partial<Worktree> & Pick<Worktree, 'id' | 'repoId'>): Worktree {
  return {
    path: `/repos/${overrides.repoId}/${overrides.id}`,
    head: 'abc1234',
    branch: 'refs/heads/feat',
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

const EMPTY_HIDDEN_VM = indexPendingVmCheckouts([])
const EMPTY_ID_SET: ReadonlySet<string> = new Set()

function makeVisibleOptions(
  repoMap: Map<string, Repo>,
  overrides: Partial<VisibleWorktreeOptions> = {}
): VisibleWorktreeOptions {
  return {
    filterRepoIds: [],
    showSleepingWorkspaces: true,
    tabsByWorktree: null,
    ptyIdsByTabId: null,
    browserTabsByWorktree: null,
    worktreeIdsWithLiveAgent: EMPTY_ID_SET,
    worktreeIdsWithStructuredChat: EMPTY_ID_SET,
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    pairedDeviceIdsByEnvironment: EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    alwaysShowDefaultBranchWorkspace: true,
    hideInactiveWorkspaces: false,
    inactiveWorkspaceDays: 7,
    inactiveWorkspaceNow: 0,
    repoMap,
    hiddenProjects: NO_HIDDEN_PROJECTS,
    workspaceHostScope: 'all',
    visibleWorkspaceHostIds: null,
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    worktreeLineageById: {},
    preserveLineageParentOrder: false,
    sortedByHostIdentity: true,
    ...overrides
  }
}

function fullExpectedVisible(
  worktreesByRepo: Record<string, Worktree[]>,
  sortedIds: readonly string[],
  options: VisibleWorktreeOptions,
  hiddenVmCheckouts: PendingVmCheckoutIndex
): Worktree[] {
  return withoutHiddenVmWorktrees(
    computeVisibleWorktrees(worktreesByRepo, sortedIds, options),
    hiddenVmCheckouts
  )
}

describe('advanceIncrementalVisibleWorktrees', () => {
  it('swaps updated visible rows in place, reuses array for hidden updates, and reorders without lineage', () => {
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const options = makeVisibleOptions(repoMap)
    const w1 = makeWorktree({ id: 'w1', repoId: 'r1', lastActivityAt: 200 })
    const w2 = makeWorktree({ id: 'w2', repoId: 'r1', lastActivityAt: 100 })
    const archived = makeWorktree({ id: 'w3', repoId: 'r1', isArchived: true, lastActivityAt: 50 })
    const sortedIds = ['|w1', '|w2']

    const v0 = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [w1, w2, archived] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v0.visibleWorktrees).toEqual([w1, w2])

    const archivedUpdated = { ...archived, comment: 'changed' }
    const v1 = advanceIncrementalVisibleWorktrees(
      v0,
      { r1: [w1, w2, archivedUpdated] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v1.visibleWorktrees).toBe(v0.visibleWorktrees)

    const w1Updated = { ...w1, lastActivityAt: 300, comment: 'active' }
    const v2 = advanceIncrementalVisibleWorktrees(
      v1,
      { r1: [w1Updated, w2, archivedUpdated] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v2.visibleWorktrees).toEqual([w1Updated, w2])
    expect(v2.visibleWorktrees[1]).toBe(w2)

    // Reordering sortedIds with no lineage reorders visible rows accurately.
    const w2Updated = { ...w2, lastActivityAt: 500 }
    const v3 = advanceIncrementalVisibleWorktrees(
      v2,
      { r1: [w1Updated, w2Updated, archivedUpdated] },
      ['|w2', '|w1'],
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v3.visibleWorktrees).toEqual([w2Updated, w1Updated])
  })

  it('recomputes when instanceId or inline lineage changes on an in-place row replacement', () => {
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const parent = makeWorktree({
      id: 'parent',
      repoId: 'r1',
      instanceId: 'inst-parent',
      isMainWorktree: true,
      branch: 'refs/heads/main'
    })
    const childWithoutInstance = makeWorktree({ id: 'child', repoId: 'r1', instanceId: undefined })
    const lineageEdge: WorktreeLineage = {
      worktreeId: 'child',
      worktreeInstanceId: 'inst-child',
      parentWorktreeId: 'parent',
      parentWorktreeInstanceId: 'inst-parent',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
    const options = makeVisibleOptions(repoMap, {
      hideDefaultBranchWorkspace: true,
      worktreeLineageById: { child: lineageEdge }
    })
    const sortedIds = ['|parent', '|child']

    // Initially child lacks instanceId, so parent is hidden by hideDefaultBranchWorkspace.
    const v0 = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [parent, childWithoutInstance] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v0.visibleWorktrees).toEqual([childWithoutInstance])

    // Backfilling instanceId activates the lineage edge and injects parent as ancestor.
    const childWithInstance = { ...childWithoutInstance, instanceId: 'inst-child' }
    const v1 = advanceIncrementalVisibleWorktrees(
      v0,
      { r1: [parent, childWithInstance] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v1.visibleWorktrees).toEqual([parent, childWithInstance])

    // Inline lineage change on a row without worktreeLineageById also triggers recompute.
    const noMapOptions = makeVisibleOptions(repoMap, { hideDefaultBranchWorkspace: true })
    const v2 = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [parent, childWithInstance] },
      sortedIds,
      noMapOptions,
      EMPTY_HIDDEN_VM
    )
    expect(v2.visibleWorktrees).toEqual([childWithInstance])

    const childWithInline: WorktreeWithInlineLineage = {
      ...childWithInstance,
      lineage: lineageEdge
    }
    const v3 = advanceIncrementalVisibleWorktrees(
      v2,
      { r1: [parent, childWithInline] },
      sortedIds,
      noMapOptions,
      EMPTY_HIDDEN_VM
    )
    expect(v3.visibleWorktrees).toEqual([parent, childWithInline])
  })

  it('matches full visible computation across forced-visible, unranked rows, hidden VMs, and option changes', () => {
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const w1 = makeWorktree({ id: 'w1', repoId: 'r1', branch: 'refs/heads/feat', head: 'abc1234' })
    const w2 = makeWorktree({
      id: 'w2',
      repoId: 'r1',
      branch: 'refs/heads/main',
      head: 'def5678',
      isMainWorktree: true
    })
    const w3 = makeWorktree({ id: 'w3', repoId: 'r1', branch: '', head: '9999999' })
    const w4 = makeWorktree({ id: 'w4', repoId: 'r1', branch: 'refs/heads/dev', head: '1111111' })
    let byRepo: Record<string, Worktree[]> = { r1: [w1, w2, w3, w4] }
    let sortedIds = ['|w1', '|w2', '|w3', '|w4']
    let hiddenVm = EMPTY_HIDDEN_VM
    let options = makeVisibleOptions(repoMap, {
      hideDetachedHeadWorkspaces: true,
      forcedVisibleWorktreeIds: ['w3']
    })

    const step = (
      prev: IncrementalVisibleWorktreesState | null
    ): IncrementalVisibleWorktreesState => {
      const next = advanceIncrementalVisibleWorktrees(prev, byRepo, sortedIds, options, hiddenVm)
      expect(next.visibleWorktrees).toEqual(
        fullExpectedVisible(byRepo, sortedIds, options, hiddenVm)
      )
      return next
    }

    let state = step(null)
    // Fresh array with equal forcedVisibleWorktreeIds reuses fast path via sameOptionalStringList.
    options = { ...options, forcedVisibleWorktreeIds: ['w3'] }
    const sameForced = step(state)
    expect(sameForced.visibleWorktrees).toBe(state.visibleWorktrees)
    state = sameForced

    // Dropping forcedVisibleWorktreeIds hides detached-HEAD w3.
    options = { ...options, forcedVisibleWorktreeIds: undefined }
    state = step(state)
    expect(state.visibleWorktrees.map((w) => w.id)).toEqual(['w1', 'w2', 'w4'])

    // Multiple unranked rows (>1) fall back cleanly and preserve catalog order (w2 before w4).
    sortedIds = ['|w1']
    state = step(state)
    expect(state.visibleWorktrees.map((w) => w.id)).toEqual(['w1', 'w2', 'w4'])

    // Hidden VM checkout hides w2.
    hiddenVm = indexPendingVmCheckouts([{ repoId: 'r1', path: w2.path }])
    state = step(state)
    expect(state.visibleWorktrees.map((w) => w.id)).toEqual(['w1', 'w4'])

    // Transitioning w1 to detached HEAD hides it when hideDetachedHeadWorkspaces is enabled.
    byRepo = { r1: [{ ...w1, branch: '', head: 'abc1234' }, w2, w3, w4] }
    state = step(state)
    expect(state.visibleWorktrees.map((w) => w.id)).toEqual(['w4'])
  })

  it('shows a row again when it gains activity while inactive workspaces are hidden', () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const options = makeVisibleOptions(repoMap, {
      hideInactiveWorkspaces: true,
      inactiveWorkspaceDays: 7,
      inactiveWorkspaceNow: now
    })
    const fresh = makeWorktree({ id: 'w1', repoId: 'r1', lastActivityAt: now - DAY })
    const old = makeWorktree({ id: 'w2', repoId: 'r1', lastActivityAt: now - 8 * DAY })
    const sortedIds = ['|w1', '|w2']

    const v0 = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [fresh, old] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v0.visibleWorktrees).toEqual([fresh])

    const revived = { ...old, lastActivityAt: now }
    const v1 = advanceIncrementalVisibleWorktrees(
      v0,
      { r1: [fresh, revived] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v1.visibleWorktrees).toEqual([fresh, revived])
  })

  it('keeps an old row this window visited recently, by its host-qualified visit key', () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const old = makeWorktree({ id: 'w1', repoId: 'r1', lastActivityAt: now - 8 * DAY })
    const options = makeVisibleOptions(repoMap, {
      hideInactiveWorkspaces: true,
      inactiveWorkspaceDays: 7,
      inactiveWorkspaceNow: now,
      lastVisitedAtByWorktreeId: { [getWorktreeHostIdentity(old)]: now - DAY }
    })

    const state = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [old] },
      ['|w1'],
      options,
      EMPTY_HIDDEN_VM
    )
    expect(state.visibleWorktrees).toEqual([old])
  })

  it('keeps an old record whose live activity stamp is recent', () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const old = makeWorktree({ id: 'w1', repoId: 'r1', lastActivityAt: now - 8 * DAY })
    const byRepo = { r1: [old] }
    const stamps = stampWorkspaceActivity(
      {
        worktreesByRepo: byRepo,
        folderWorkspaces: [],
        worktreeActivityStamps: NO_ACTIVITY_STAMPS,
        folderActivityStamps: NO_ACTIVITY_STAMPS
      },
      'w1',
      now - DAY
    )?.worktreeActivityStamps
    const options = makeVisibleOptions(repoMap, {
      hideInactiveWorkspaces: true,
      inactiveWorkspaceDays: 7,
      inactiveWorkspaceNow: now,
      worktreeActivityStamps: stamps
    })

    const state = advanceIncrementalVisibleWorktrees(
      null,
      byRepo,
      ['|w1'],
      options,
      EMPTY_HIDDEN_VM
    )
    expect(state.visibleWorktrees).toEqual([old])
  })

  it('keeps old pinned rows and rows whose agent is still unfinished', () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const pinned = makeWorktree({
      id: 'w1',
      repoId: 'r1',
      isPinned: true,
      lastActivityAt: now - 8 * DAY
    })
    const waiting = makeWorktree({ id: 'w2', repoId: 'r1', lastActivityAt: now - 8 * DAY })
    const old = makeWorktree({ id: 'w3', repoId: 'r1', lastActivityAt: now - 8 * DAY })
    const options = makeVisibleOptions(repoMap, {
      hideInactiveWorkspaces: true,
      inactiveWorkspaceDays: 7,
      inactiveWorkspaceNow: now,
      worktreeIdsWithUnfinishedAgent: new Set(['w2'])
    })

    const state = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [pinned, waiting, old] },
      ['|w1', '|w2', '|w3'],
      options,
      EMPTY_HIDDEN_VM
    )
    expect(state.visibleWorktrees).toEqual([pinned, waiting])
  })

  it('hides an old row once unpinned and shows it again once re-pinned', () => {
    const DAY = 86_400_000
    const now = 100 * DAY
    const repoMap = new Map([['r1', makeRepo('r1', 'Repo One')]])
    const options = makeVisibleOptions(repoMap, {
      hideInactiveWorkspaces: true,
      inactiveWorkspaceDays: 7,
      inactiveWorkspaceNow: now
    })
    const fresh = makeWorktree({ id: 'w1', repoId: 'r1', lastActivityAt: now - DAY })
    const pinned = makeWorktree({
      id: 'w2',
      repoId: 'r1',
      isPinned: true,
      lastActivityAt: now - 8 * DAY
    })
    const sortedIds = ['|w1', '|w2']

    const v0 = advanceIncrementalVisibleWorktrees(
      null,
      { r1: [fresh, pinned] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v0.visibleWorktrees).toEqual([fresh, pinned])

    const unpinned = { ...pinned, isPinned: false }
    const v1 = advanceIncrementalVisibleWorktrees(
      v0,
      { r1: [fresh, unpinned] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v1.visibleWorktrees).toEqual(
      fullExpectedVisible({ r1: [fresh, unpinned] }, sortedIds, options, EMPTY_HIDDEN_VM)
    )
    expect(v1.visibleWorktrees).toEqual([fresh])

    const repinned = { ...unpinned, isPinned: true }
    const v2 = advanceIncrementalVisibleWorktrees(
      v1,
      { r1: [fresh, repinned] },
      sortedIds,
      options,
      EMPTY_HIDDEN_VM
    )
    expect(v2.visibleWorktrees).toEqual([fresh, repinned])
  })
})
