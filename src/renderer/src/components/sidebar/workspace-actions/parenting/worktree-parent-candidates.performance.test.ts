import { expect, it } from 'vitest'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { makeWorktree } from '../../../../store/slices/worktrees/worktree.test-fixture'
import { getCachedRowsByIdentity, worktreeParentPlacementFor } from './worktree-parent-candidates'

// STA-32355 (#76926, fixed in #77089): pending saves caused a full scan per selected row per hover.
it('checks changing parent chains without scanning the drag snapshot again', () => {
  const rows = Array.from({ length: 300 }, (_, i) =>
    makeWorktree({ id: `r::${i}`, repoId: 'r', hostId: 'local' })
  )
  let visits = 0
  const worktrees = new Proxy(rows, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        visits++
      }
      return Reflect.get(target, key, receiver)
    }
  })
  const parent = rows[299]!
  const parentId = getWorktreeHostIdentity(parent)
  const indexed = getCachedRowsByIdentity(worktrees)
  expect(indexed.get(parentId)).toBe(parent)
  expect(visits).toBe(300)
  const args = { worktrees, worktreeMap: indexed, repoMap: new Map(), lineageById: {} }
  for (const child of rows.slice(0, 10)) {
    const pending = new Map([[parentId, getWorktreeHostIdentity(child)]])
    expect(
      worktreeParentPlacementFor({ ...args, child, parentIdentities: pending })(parent)
    ).toBeNull()
    expect(
      worktreeParentPlacementFor({ ...args, child, parentIdentities: new Map() })(parent)
    ).toBe('same-machine')
  }
  expect(visits).toBe(300)
  const replacement = { ...parent, instanceId: 'replacement' }
  expect(getCachedRowsByIdentity([...rows.slice(0, -1), replacement]).get(parentId)).toBe(
    replacement
  )
})
