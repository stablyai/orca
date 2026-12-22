import { describe, expect, it } from 'vitest'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { withoutHiddenVmWorktrees } from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getGitHubPRCacheKeyCandidates } from '../../../../../../shared/github/cache/github-cache-key'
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
    hideMergedWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    pairedDeviceIdsByEnvironment: EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    alwaysShowDefaultBranchWorkspace: true,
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
  it('keeps the local row when only the same branch on another host merged', () => {
    const repo = makeRepo('r1', 'Repo One')
    const remote = { ...repo, executionHostId: 'runtime:other' } satisfies Repo
    const localRow = makeWorktree({ id: 'local', repoId: repo.id })
    const remoteRow = makeWorktree({
      id: 'remote',
      repoId: repo.id,
      hostId: remote.executionHostId
    })
    const [key] = getGitHubPRCacheKeyCandidates(remote, 'feat')
    const options = makeVisibleOptions(getIndexedRepoMap([repo, remote]), {
      hideMergedWorkspaces: true,
      sortedByHostIdentity: false,
      prCache: { [key]: { data: { state: 'merged' } } }
    })
    expect(
      computeVisibleWorktrees({ r1: [localRow, remoteRow] }, ['local', 'remote'], options)
    ).toEqual([localRow])
  })

  it('hides a merged SSH row that a paired HUB owns when another host shares its repo', () => {
    const local = makeRepo('r1', 'Repo One')
    const hub = { ...local, executionHostId: 'runtime:hub' } satisfies Repo
    const row = makeWorktree({
      id: 'hub-ssh',
      repoId: local.id,
      hostId: 'ssh:target',
      runtimeOwnerEnvironmentId: 'hub'
    })
    const [key] = getGitHubPRCacheKeyCandidates(hub, 'feat')
    const options = makeVisibleOptions(getIndexedRepoMap([local, hub]), {
      hideMergedWorkspaces: true,
      sortedByHostIdentity: false,
      prCache: { [key]: { data: { state: 'merged' } } }
    })
    expect(computeVisibleWorktrees({ r1: [row] }, ['hub-ssh'], options)).toEqual([])
  })

  it('recomputes merged visibility as cached reviews and workspace branches change', () => {
    const repo = makeRepo('r1', 'Repo One')
    const reviewed = makeWorktree({
      id: 'reviewed',
      repoId: repo.id,
      branch: 'refs/heads/reviewed'
    })
    const closed = makeWorktree({ id: 'closed', repoId: repo.id, branch: 'refs/heads/closed' })
    const [reviewedKey] = getGitHubPRCacheKeyCandidates(repo, 'reviewed')
    const [closedKey] = getGitHubPRCacheKeyCandidates(repo, 'closed')
    const options = makeVisibleOptions(new Map([[repo.id, repo]]), {
      hideMergedWorkspaces: true,
      prCache: { [closedKey]: { data: { state: 'closed' } } }
    })
    const rows = { [repo.id]: [reviewed, closed] }
    const sortedIds = ['|reviewed', '|closed']
    const advance = (
      previous: IncrementalVisibleWorktreesState | null,
      worktrees = rows,
      view = options
    ) => advanceIncrementalVisibleWorktrees(previous, worktrees, sortedIds, view, EMPTY_HIDDEN_VM)

    const initial = advance(null)
    expect(initial.visibleWorktrees).toEqual([reviewed, closed])

    const mergedOptions = {
      ...options,
      prCache: { ...options.prCache, [reviewedKey]: { data: { state: 'merged' } } }
    }
    const merged = advance(initial, rows, mergedOptions)
    expect(merged.visibleWorktrees).toEqual([closed])

    const switched = { ...reviewed, branch: 'refs/heads/new-branch' }
    expect(
      advance(merged, { [repo.id]: [switched, closed] }, mergedOptions).visibleWorktrees
    ).toEqual([switched, closed])
  })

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
})
