import { expect, it } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  countUnreadParentsKeptByChildren,
  countUnreadWorktreesInBucket
} from './unread-badge-count'

it('counts unread copies of one worktree on two hosts as two, as the sidebar shows two rows', () => {
  const id = 'repo-1::/work/feature'
  const count = countUnreadWorktreesInBucket(
    [
      makeWorktree({ id, repoId: 'repo-1', hostId: 'local', isUnread: true }),
      makeWorktree({ id, repoId: 'repo-1', hostId: 'ssh:box', isUnread: true })
    ],
    {
      repoMap: new Map(),
      visibleHostIds: null,
      defaultHostId: 'local',
      hiddenOtherDevicePairings: null
    }
  )
  expect(count.count).toBe(2)
})

it('counts an unread parent from another device that the sidebar keeps above a child it shows', () => {
  const owned = { runtimeOwnerEnvironmentId: 'env-1' }
  const parent = makeWorktree({
    id: 'repo-1::/work/parent',
    repoId: 'repo-1',
    isUnread: true,
    creatorProvenance: { kind: 'host' },
    ...owned
  })
  const child = makeWorktree({
    id: 'repo-1::/work/child',
    repoId: 'repo-1',
    creatorProvenance: { kind: 'paired-device', deviceId: 'dev-me' },
    ...owned
  })
  const sources = {
    repoMap: new Map(),
    visibleHostIds: null,
    defaultHostId: 'local' as const,
    hiddenOtherDevicePairings: new Map([['env-1', 'dev-me']])
  }
  const bucket = countUnreadWorktreesInBucket([parent, child], sources)
  expect(bucket.count).toBe(0)
  expect(bucket.ownedElsewhere).toEqual([parent])
  const childrenOf = (children: Worktree[]) =>
    new Map([[getWorktreeHostIdentity(parent), children]])
  expect(countUnreadParentsKeptByChildren([parent], childrenOf([child]), sources)).toBe(1)
  expect(countUnreadParentsKeptByChildren([parent], childrenOf([]), sources)).toBe(0)
})
