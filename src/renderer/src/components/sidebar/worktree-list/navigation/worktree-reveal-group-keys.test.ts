import { expect, it } from 'vitest'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { repo, worktree } from '../grouping/worktree-list-groups-test-fixtures'
import { getWorktreeRevealCollapsedGroupKeys } from './worktree-reveal-group-keys'

const remoteRepo = {
  id: 'repo-remote',
  path: '/home/alice/orca',
  displayName: 'orca',
  badgeColor: '#111111',
  addedAt: 1,
  connectionId: 'gpu-vm'
} as const
const remoteWorktree = {
  ...worktree,
  id: 'wt-remote',
  repoId: remoteRepo.id,
  path: '/home/alice/orca-feature',
  displayName: 'remote feature'
} as const

it('reveals the host section containing a nested cross-host workspace', () => {
  const child = { ...remoteWorktree, hostId: 'ssh:gpu-vm' } as const
  const collapsedGroups = new Set(['host:local', 'host:ssh:gpu-vm', 'lineage:wt-1'])
  const keys = getWorktreeRevealCollapsedGroupKeys({
    worktree: child,
    worktrees: [worktree, child],
    repoMap: new Map([
      [repo.id, repo],
      [remoteRepo.id, remoteRepo]
    ]),
    worktreeLineageById: {},
    lineageParentIdentities: new Map([
      [getWorktreeHostIdentity(child), getWorktreeHostIdentity(worktree)]
    ]),
    defaultHostId: 'local',
    hostScopedGroups: true,
    collapsedGroups,
    groupBy: 'repo',
    pinnedDisplayPolicy: 'single-location',
    prCache: null,
    workspaceStatuses: [],
    projectGroups: []
  })
  expect(new Set(keys)).toEqual(new Set(['host:local', 'lineage:wt-1']))
})
