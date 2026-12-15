import { expect, it } from 'vitest'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  remoteRepo,
  remoteWorktree,
  repo,
  worktree
} from '../grouping/worktree-list-groups-test-fixtures'
import { getWorktreeRevealCollapsedGroupKeys } from './worktree-reveal-group-keys'

it('reveals the host section containing a nested cross-host workspace', () => {
  const child = { ...remoteWorktree, hostId: 'ssh:gpu-vm' } as const
  const collapsedGroups = new Set(['host:local', 'host:ssh:gpu-vm', 'lineage:wt-1'])
  expect(
    getWorktreeRevealCollapsedGroupKeys({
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
  ).toEqual(['host:local', 'lineage:wt-1'])
})
