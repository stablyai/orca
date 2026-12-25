import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  NO_ACTIVITY_STAMPS,
  stampWorkspaceActivity,
  retireWorkspaceActivityStamps
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { slotTargetsOfKind } from './worktree-card-slot-targets'
import {
  selectCollapsedLineageSlots,
  selectLineageLatestAt,
  collectLineageSlotTargets
} from './worktree-card-slot-rollup'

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

it('keeps live range times and unread navigation aligned across batched edits and moves', () => {
  const row = (name: string, isUnread = false) =>
    makeWorktree({
      id: `repo::/${name}`,
      repoId: 'repo',
      hostId: 'local',
      lastActivityAt: 1,
      isUnread
    })
  const parent = row('parent'),
    nested = row('nested'),
    a = row('a', true),
    b = row('b', true),
    read = row('read')
  const other = { ...a, hostId: 'ssh:other' as const }
  function range(worktrees: (typeof a)[], index = 0) {
    return {
      tree: {
        worktrees,
        identities: worktrees.map(getWorktreeHostIdentity),
        ends: worktrees.map(() => worktrees.length)
      },
      index,
      length: worktrees.length - index - 1
    }
  }
  const rows = [parent, nested, a, b, read]
  const root = range(rows)
  const hidden = { ...root, index: 1, length: 3 }
  const remote = range([parent, other])
  const state = useAppStore.getState
  useAppStore.setState({ worktreesByRepo: { repo: [...rows, other] } })
  const latest = (source = root) => selectLineageLatestAt(state(), source)
  const unread = () => selectCollapsedLineageSlots(state(), hidden)
  expect(latest()).toBe(1)
  expect(latest(remote)).toBe(1)
  const stamp = (id: string, time: number) =>
    useAppStore.setState(stampWorkspaceActivity(state(), id, time)!)
  stamp(b.id, 20)
  stamp(a.id, 30)
  stamp(read.id, 40)
  useAppStore.setState(
    retireWorkspaceActivityStamps(state(), [{ identity: getWorktreeHostIdentity(other) }])
  )
  expect(latest()).toBe(40)
  expect(latest(remote)).toBe(1)
  expect(unread()).toMatchObject({ unread: true, unreadAt: 30 })
  expect(
    slotTargetsOfKind(collectLineageSlotTargets(state(), hidden), 'unread').map((t) => [
      t.worktreeId,
      t.at
    ])
  ).toEqual([
    ['repo::/a', 30],
    ['repo::/b', 20]
  ])
  expect(latest(range([parent, b]))).toBe(20)
  expect(latest(range([nested, a]))).toBe(30)
  useAppStore.setState(retireWorkspaceActivityStamps(state(), [{ id: a.id }]))
  expect(unread().unreadAt).toBe(20)
  useAppStore.setState({ worktreeActivityStamps: NO_ACTIVITY_STAMPS })
  expect(latest()).toBe(1)
  expect(unread().unreadAt).toBe(1)
})
