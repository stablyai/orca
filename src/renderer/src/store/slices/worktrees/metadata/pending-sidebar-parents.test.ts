import { expect, it } from 'vitest'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../worktree.test-fixture'
import { selectSidebarChildrenByParentIdentity } from './cross-store-lineage-parents'
import { applyWorktreeLineageUpdate } from './worktree-lineage-refresh'

it('keeps a queued detach visible through the earlier reply and restores the confirmed parent on rejection', async () => {
  const store = createTestStore()
  const hostId = 'runtime:remote'
  const child = makeWorktree({ id: 'r::/child', repoId: 'r', hostId, instanceId: 'child' })
  const parent = makeWorktree({ id: 'r::/parent', repoId: 'r', hostId, instanceId: 'parent' })
  const twin = makeWorktree({ id: child.id, repoId: 'r', hostId: 'local', instanceId: 'twin' })
  store.setState({ worktreesByRepo: { r: [child, parent, twin] } })
  const children = () =>
    selectSidebarChildrenByParentIdentity(store.getState(), new Map())
      .get('runtime:remote|r::/parent')
      ?.map((row) => row.instanceId) ?? []
  const move = store.getState().withPendingSidebarParent
  const nest = Promise.withResolvers<void>()
  const detach = Promise.withResolvers<void>()
  const first = move([child], parent, async () => {
    await nest.promise
    const lineage = {
      worktreeId: child.id,
      worktreeInstanceId: 'child',
      parentWorktreeId: parent.id,
      parentWorktreeInstanceId: 'parent',
      origin: 'manual' as const,
      capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
      createdAt: 1
    }
    applyWorktreeLineageUpdate(store.setState, child.id, {
      target: { kind: 'environment', environmentId: 'remote' },
      hostId,
      lineage,
      updatedRemoteWorktree: { ...child, lineage }
    })
  })
  expect(children()).toEqual(['child'])
  expect(store.getState().worktreeLineageById).toEqual({})
  const second = move([child], null, async () => {
    expect(store.getState().worktreeLineageById[child.id]?.parentWorktreeId).toBe('r::/parent')
    await detach.promise
  })
  store.setState({ worktreesByRepo: { r: [{ ...child, manualOrder: 77 }, parent, twin] } })
  expect(children()).toEqual([])
  nest.resolve()
  await first
  expect(children()).toEqual([])
  detach.reject(new Error('refused'))
  await expect(second).rejects.toThrow('refused')
  expect(children()).toEqual(['child'])
  expect(store.getState().worktreesByRepo.r[0].manualOrder).toBe(77)
  expect(store.getState().pendingSidebarParents.size).toBe(0)
})
