import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { collectLineageSlotTargets } from './worktree-card-slot-rollup'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('retargets a cached unread descendant after its repository changes hosts', () => {
  const repo = { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }
  const worktrees = [
    makeWorktree({ id: 'repo::/repo', repoId: repo.id }),
    makeWorktree({ id: 'repo::/child', repoId: repo.id, isUnread: true })
  ]
  const tree = { identities: worktrees.map(getWorktreeHostIdentity), worktrees, ends: [2, 2] }
  const source = { tree, index: 0, length: 1 }
  const target = () => collectLineageSlotTargets(useAppStore.getState(), source)[0]?.executionHostId
  useAppStore.setState({ repos: [repo], worktreesByRepo: { repo: worktrees } })
  expect(target()).toBe('local')
  useAppStore.setState({ repos: [{ ...repo, connectionId: 'server' }] })
  expect(target()).toBe('ssh:server')
})
