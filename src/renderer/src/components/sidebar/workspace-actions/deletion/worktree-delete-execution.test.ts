import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { toSshExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  confirmsForcedDelete,
  getTrustedStoreGitStatus
} from './delete-worktree-dirty-change-counts'
import { getWorkspaceDeleteLineage } from './workspace-delete-lineage'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'
import { runDialogForceDelete } from './delete-worktree-dialog-force-delete'
import { createRemoveWorktree } from '@/store/slices/worktrees/teardown/remove-worktree'
import { mergeSpaceWindowDeleteStates } from '@/components/workspace-space/space-window-state'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))

function makeTarget(id: string, path: string, overrides: Partial<Worktree> = {}): Worktree {
  return makeWorktree({ id, repoId: 'repo', path, instanceId: id, ...overrides })
}

function lineageOf(child: Worktree, parent: Worktree): WorktreeLineage {
  return {
    worktreeId: child.id,
    worktreeInstanceId: child.id,
    parentWorktreeId: parent.id,
    parentWorktreeInstanceId: parent.id,
    origin: 'manual',
    capture: { source: 'manual-action', confidence: 'explicit' },
    createdAt: 1
  }
}

async function deleteWithDescendants(
  root: Worktree,
  worktrees: Worktree[],
  lineage: [child: Worktree, parent: Worktree][],
  failingIds: readonly string[] = [],
  replacedIds: readonly string[] = []
): Promise<{ removedIds: string[]; finishOrder: string[] }> {
  const lineageById = Object.fromEntries(
    lineage.map(([child, parent]) => [child.id, lineageOf(child, parent)])
  )
  const finishOrder: string[] = []
  useAppStore.setState({
    worktreesByRepo: {
      repo: worktrees.map((row) =>
        replacedIds.includes(row.id) ? { ...row, instanceId: `${row.id}-replaced` } : row
      )
    },
    worktreeLineageById: lineageById,
    removeWorktree: async ({ id, executionHostId }) => {
      // Shorter IDs finish first, so a parent that does not wait finishes before its children.
      // ast-grep-ignore: test-no-real-time-wait -- runs under vi.useFakeTimers; staggers removals in fake time
      await new Promise((resolve) => setTimeout(resolve, id.length))
      useAppStore.getState().clearWorktreeDeleteState(id, executionHostId ?? undefined)
      finishOrder.push(id)
      return failingIds.includes(id) ? { ok: false, error: 'Archive hook failed' } : { ok: true }
    }
  })
  const { deleteAllTargets, lineageParentIdentityByIdentity } = getWorkspaceDeleteLineage(
    root,
    worktrees,
    lineageById
  )
  const removal = runWorktreeDeletesInParallel(
    deleteAllTargets,
    {},
    lineageParentIdentityByIdentity
  )
  await vi.runAllTimersAsync()
  const removed = await removal
  return { removedIds: removed.map(({ id }) => id).toSorted(), finishOrder }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
})

it('rejects a paired clean status after the same path was last read locally as clean', () => {
  const local = makeWorktree({ id: 'repo1::/topic', repoId: TEST_REPO.id })
  useAppStore.setState({ repos: [TEST_REPO] })
  const { setGitStatus } = useAppStore.getState()
  const clean = { entries: [], conflictOperation: 'unknown' as const }
  setGitStatus(local.id, clean, 'local')
  expect(getTrustedStoreGitStatus(local, useAppStore.getState())).toEqual([])
  setGitStatus(local.id, clean, 'runtime:box')
  expect(getTrustedStoreGitStatus(local, useAppStore.getState())).toBeUndefined()
})

it('keeps changes the confirmed dialog did not show', async () => {
  const listed = makeTarget('listed', '/ws/listed')
  const late = makeTarget('late', '/ws/late')
  const slow = makeTarget('slow', '/ws/slow')
  const unchecked = makeTarget('unchecked', '/ws/unchecked')
  const targets = [listed, late, slow, unchecked]
  const shown = {
    checkStates: new Map([
      [listed.id, 'complete' as const],
      [late.id, 'complete' as const],
      [slow.id, 'checking' as const]
    ]),
    counts: new Map([[listed.id, 1]])
  }
  useAppStore.setState({
    worktreesByRepo: { repo: targets },
    // All of them have changed files, which Git removes only when forced.
    removeWorktree: async (_target, force) =>
      force ? { ok: true } : { ok: false, error: 'It has changed files.' }
  })
  const removal = runWorktreeDeletesInParallel(targets, {
    force: true,
    mayForce: (target) => confirmsForcedDelete([], target, shown)
  })
  await vi.runAllTimersAsync()
  expect((await removal).map(({ id }) => id)).toEqual([listed.id])
})

describe('Delete with Descendants', () => {
  // Orca places lineage children in sibling directories, so only lineage relates these rows.
  const parent = makeTarget('parent', '/ws/parent')
  const child = makeTarget('child-with-long-id', '/ws/child-with-long-id')
  const grandchild = makeTarget('grandchild-with-longest-id', '/ws/grandchild-with-longest-id')
  const sibling = makeTarget('sibling-long-id', '/ws/sibling-long-id')
  const remoteChild = makeTarget('remote-child-long-id', '/ws/remote', {
    hostId: toSshExecutionHostId('box')
  })
  const worktrees = [parent, child, grandchild, sibling, remoteChild]
  const lineage: [Worktree, Worktree][] = [
    [child, parent],
    [grandchild, child],
    [sibling, parent],
    [remoteChild, parent]
  ]

  it('removes every lineage descendant before its parent', async () => {
    const { removedIds, finishOrder } = await deleteWithDescendants(parent, worktrees, lineage)

    expect(removedIds).toEqual(worktrees.map(({ id }) => id).toSorted())
    expect(finishOrder.indexOf(grandchild.id)).toBeLessThan(finishOrder.indexOf(child.id))
    expect(finishOrder.at(-1)).toBe(parent.id)
  })

  it('keeps each ancestor of a failed descendant and still removes unrelated branches', async () => {
    expect(
      (await deleteWithDescendants(parent, worktrees, lineage, [grandchild.id])).removedIds
    ).toEqual([remoteChild.id, sibling.id].toSorted())
    expect(
      (await deleteWithDescendants(parent, worktrees, lineage, [remoteChild.id])).removedIds
    ).toEqual([child.id, grandchild.id, sibling.id].toSorted())
  })

  it('keeps an ancestor whose lineage child was replaced above a failed grandchild', async () => {
    const chain = [parent, child, grandchild]
    const chainLineage: [Worktree, Worktree][] = [
      [child, parent],
      [grandchild, child]
    ]

    expect(
      (await deleteWithDescendants(parent, chain, chainLineage, [grandchild.id], [child.id]))
        .removedIds
    ).toEqual([])
  })

  it('keeps the folder around a nested child of another repo that was re-added', async () => {
    const outer = makeTarget('outer', '/ws/outer')
    const inner = makeTarget('inner', '/ws/outer/inner', { repoId: 'other', checkoutId: 'inner@1' })
    const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
    useAppStore.setState({
      worktreesByRepo: { repo: [outer], other: [{ ...inner, checkoutId: 'inner@2' }] },
      removeWorktree
    })

    expect(await runWorktreeDeletesInParallel([outer, inner], { force: true })).toEqual([])
    expect(removeWorktree).not.toHaveBeenCalled()
  })

  it('lets nesting win a lineage cycle', async () => {
    // Inner sits inside its own lineage child, so Git needs it gone before outer.
    const root = makeTarget('root', '/ws/root-with-the-longest-path')
    const inner = makeTarget('inner', '/ws/outer/inner')
    const outer = makeTarget('outer', '/ws/outer')
    const rows = [root, inner, outer]
    const cycle: [Worktree, Worktree][] = [
      [inner, root],
      [outer, inner]
    ]

    const { removedIds, finishOrder } = await deleteWithDescendants(root, rows, cycle)
    expect(removedIds).toEqual([inner.id, outer.id, root.id])
    expect(finishOrder[0]).toBe(inner.id)
    expect((await deleteWithDescendants(root, rows, cycle, [inner.id])).removedIds).toEqual([])
  })
})

describe('force-delete refusal ownership', () => {
  const doomed = makeTarget('repo::/ws/doomed', '/ws/doomed')
  const sibling = makeTarget('repo::/ws/sibling', '/ws/sibling')
  const forceDelete = (): void =>
    runDialogForceDelete({
      worktreeId: doomed.id,
      currentWorktrees: [doomed],
      removeWorktree: useAppStore.getState().removeWorktree,
      closeModal: vi.fn(),
      onDeleted: null,
      confirmedDiscards: new Map()
    })
  const realForceDelete = (completeRemoval: Parameters<typeof createRemoveWorktree>[2]): void => {
    useAppStore.setState({
      activeView: 'terminal',
      activeRepoId: 'repo',
      activeWorktreeId: sibling.id,
      showSleepingWorkspaces: true,
      repos: [{ id: 'repo', path: '/ws/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
      worktreesByRepo: { repo: [doomed, sibling] },
      removeWorktree: createRemoveWorktree(
        useAppStore.setState,
        useAppStore.getState,
        completeRemoval
      )
    })
  }
  const flush = async (): Promise<void> => {
    await Promise.resolve()
    await Promise.resolve()
  }

  it('lets a Main-owned delete state follow Main failure and clear snapshots', () => {
    const key = doomed.id
    const deleting: WorktreeDeleteState = {
      isDeleting: true,
      phase: 'deleting',
      error: null,
      canForceDelete: false,
      forceDeleteReason: null
    }
    const failed: WorktreeDeleteState = {
      isDeleting: false,
      error: 'failed',
      canForceDelete: true,
      forceDeleteReason: null
    }
    const afterDeleting = mergeSpaceWindowDeleteStates({}, { [key]: deleting }, {})
    expect(afterDeleting[key]).toBe(deleting)
    const afterFailure = mergeSpaceWindowDeleteStates(
      afterDeleting,
      { [key]: failed },
      { [key]: deleting }
    )
    expect(afterFailure).toEqual({ [key]: failed })
    expect(mergeSpaceWindowDeleteStates(afterFailure, {}, { [key]: failed })).toEqual({})
  })

  it('keeps a locally owned active mark over a Main snapshot that also reports deleting', async () => {
    const refusal = Promise.withResolvers<void>()
    realForceDelete(async () => {
      await refusal.promise
      throw new Error('local refusal')
    })

    forceDelete()
    const localMark = useAppStore.getState().deleteStateByWorktreeId[doomed.id]
    const mainDeleting: WorktreeDeleteState = {
      isDeleting: true,
      phase: 'deleting',
      error: null,
      canForceDelete: false,
      forceDeleteReason: null
    }
    useAppStore.setState({
      deleteStateByWorktreeId: mergeSpaceWindowDeleteStates(
        useAppStore.getState().deleteStateByWorktreeId,
        { [doomed.id]: mainDeleting },
        {}
      )
    })
    expect(useAppStore.getState().deleteStateByWorktreeId[doomed.id]).toBe(localMark)
    refusal.resolve()
    await flush()

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(expect.anything(), {
      description: 'local refusal'
    })
  })

  it('keeps a superseded force-delete refusal off the newer attempt', async () => {
    const firstRefusal = Promise.withResolvers<void>()
    const secondRemoval = Promise.withResolvers<void>()
    let attempt = 0
    realForceDelete(async () => {
      attempt += 1
      if (attempt === 1) {
        await firstRefusal.promise
        throw new Error('older refusal')
      }
      await secondRemoval.promise
      throw new Error('newer refusal')
    })

    forceDelete()
    forceDelete()
    firstRefusal.resolve()
    await flush()

    expect(toast.error).not.toHaveBeenCalled()

    secondRemoval.resolve()
    await flush()

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(expect.anything(), {
      description: 'newer refusal'
    })
  })

  it('reports the current force-delete refusal when a Space snapshot replays an older row error', async () => {
    const refusal = Promise.withResolvers<void>()
    realForceDelete(async () => {
      await refusal.promise
      throw new Error('current refusal')
    })

    forceDelete()
    const olderError: WorktreeDeleteState = {
      isDeleting: false,
      error: 'older refusal',
      canForceDelete: false,
      forceDeleteReason: null
    }
    useAppStore.setState({
      deleteStateByWorktreeId: mergeSpaceWindowDeleteStates(
        useAppStore.getState().deleteStateByWorktreeId,
        { [doomed.id]: olderError },
        { [doomed.id]: olderError }
      )
    })
    refusal.resolve()
    await flush()

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith(expect.anything(), {
      description: 'current refusal'
    })
  })
})
