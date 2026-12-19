// A hidden workspace leaves the sidebar list, and nothing that lists other rows brings it back.
import { describe, expect, it } from 'vitest'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import { indexPendingVmCheckouts } from '../../../../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { computeVisibleWorktreeIds, type VisibleWorktreeOptions } from './compute-visible-worktrees'
import { advanceIncrementalVisibleWorktrees } from './incremental-visible-worktrees'

const hidden = makeWorktree({
  id: 'repo::/work/hidden',
  repoId: 'repo',
  instanceId: 'hidden-1',
  hiddenAt: 1700
})
const listed = makeWorktree({ id: 'repo::/work/listed', repoId: 'repo' })
const child = makeWorktree({ id: 'repo::/work/child', repoId: 'repo', instanceId: 'child-1' })

const options: VisibleWorktreeOptions = {
  filterRepoIds: [],
  showSleepingWorkspaces: true,
  tabsByWorktree: null,
  ptyIdsByTabId: null,
  worktreeIdsWithLiveAgent: new Set(),
  hideDefaultBranchWorkspace: false,
  hideAutomationGeneratedWorkspaces: false,
  hideCliCreatedWorkspaces: false,
  hideDetachedHeadWorkspaces: false,
  hideWorkspacesFromOtherDevices: false,
  pairedDeviceIdsByEnvironment: new Map(),
  repoMap: new Map(),
  hiddenProjects: NO_HIDDEN_PROJECTS,
  workspaceHostScope: 'all',
  defaultHostId: 'local',
  worktreeLineageById: {}
}

function visible(worktrees: Worktree[], extra: Partial<VisibleWorktreeOptions> = {}): string[] {
  return computeVisibleWorktreeIds({ repo: worktrees }, [], { ...options, ...extra })
}

describe('hidden workspaces in the sidebar list', () => {
  it('drops a hidden workspace and keeps the rest', () => {
    expect(visible([hidden, listed])).toEqual([listed.id])
  })

  it('keeps it out when it is the active row or a listed child names it as parent', () => {
    const lineage = {
      [child.id]: {
        worktreeId: child.id,
        worktreeInstanceId: 'child-1',
        parentWorktreeId: hidden.id,
        parentWorktreeInstanceId: 'hidden-1',
        origin: 'manual' as const,
        capture: { source: 'explicit-cli-flag' as const, confidence: 'explicit' as const },
        createdAt: 1
      }
    }
    const ids = visible([hidden, child], {
      worktreeLineageById: lineage,
      injectLineageAncestors: true,
      forcedVisibleWorktreeIds: [hidden.id]
    })
    expect(ids).not.toContain(hidden.id)
    expect(ids).toContain(child.id)
  })

  it('lists it for callers that ask, such as the notification mute', () => {
    expect(visible([hidden, listed], { listHiddenWorktrees: true })).toEqual(
      expect.arrayContaining([hidden.id, listed.id])
    )
  })

  it('drops a row the moment it is hidden and lists it again when unhidden, on the incremental path', () => {
    // One sortedIds array, so each step after the first takes the in-place replacement path.
    const sortedIds: string[] = []
    const noVms = indexPendingVmCheckouts([])
    const shown = { ...hidden, hiddenAt: null }
    type State = ReturnType<typeof advanceIncrementalVisibleWorktrees>
    const step = (
      prev: State | null,
      rows: Worktree[],
      extra: Partial<VisibleWorktreeOptions> = {}
    ) =>
      advanceIncrementalVisibleWorktrees(
        prev,
        { repo: rows },
        sortedIds,
        { ...options, ...extra },
        noVms
      )
    const ids = (state: State): string[] => state.visibleWorktrees.map((worktree) => worktree.id)

    const before = step(null, [shown, listed])
    expect(ids(before)).toEqual([shown.id, listed.id])
    const afterHide = step(before, [hidden, listed])
    expect(ids(afterHide)).toEqual([listed.id])
    expect(ids(step(afterHide, [shown, listed]))).toEqual([shown.id, listed.id])
    expect(ids(step(afterHide, [hidden, listed], { listHiddenWorktrees: true }))).toEqual(
      expect.arrayContaining([hidden.id, listed.id])
    )
  })
})
