import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { stampWorkspaceActivity } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { selectLineageLatestAt } from './worktree-card-slot-rollup'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('shares one changed leaf across overlapping parent ranges and skips unrelated stamps', () => {
  const rows = Array.from({ length: 103 }, (_, i) =>
    makeWorktree({ id: `repo::/${i}`, repoId: 'repo', lastActivityAt: 1 })
  )
  useAppStore.setState({ worktreesByRepo: { repo: rows } })
  let visits = 0
  const worktrees = rows.slice(0, 102)
  const tree = {
    worktrees,
    ends: worktrees.map(() => 102),
    identities: new Proxy(worktrees.map(getWorktreeHostIdentity), {
      get(target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          visits++
        }
        return Reflect.get(target, key)
      }
    })
  }
  const flat = tree.identities
  const state = useAppStore.getState
  const read = () => [
    ...[0, 1].map((index) => selectLineageLatestAt(state(), { tree, index, length: 101 - index })),
    selectLineageLatestAt(state(), flat)
  ]
  expect(read()).toEqual([1, 1, 1])
  visits = 0
  useAppStore.setState(stampWorkspaceActivity(state(), 'repo::/102', 2)!)
  expect(read()).toEqual([1, 1, 1])
  expect(visits).toBe(0)
  useAppStore.setState(stampWorkspaceActivity(state(), 'repo::/101', 3)!)
  expect(read()).toEqual([3, 3, 3])
  expect(visits).toBeLessThanOrEqual(4)
})
