import { expect, it } from 'vitest'
import type { Worktree } from '../workspace-list/workspace-list-types'
import {
  recordServerProjectRemoval,
  serverReadMark,
  settleServerProjectRemovals,
  withoutRemovedServerProjects
} from './server-project-removals'

it('filters an older read’s late answer even after a newer read settled the removal', () => {
  const host = { hostId: 'runtime:a', label: 'a', health: 'available', relay: 'ready' } as const
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only hostId and repoId.
  const row = { hostId: 'runtime:a', repoId: 'repo-1', worktreeId: 'wt-1' } as unknown as Worktree
  const answer = { hosts: [host], rows: [[row]], hiddenHostIds: [] }

  const olderRead = serverReadMark()
  recordServerProjectRemoval('runtime:a', 'repo-1')
  const newerRead = serverReadMark()

  // A newer read answered with rows the desktop held from before the removal settles nothing.
  expect(settleServerProjectRemovals(answer, newerRead).rows).toEqual([[]])
  expect(settleServerProjectRemovals({ ...answer, rows: [[]] }, newerRead).rows).toEqual([[]])
  expect(settleServerProjectRemovals(answer, olderRead).rows).toEqual([[]])
  expect(settleServerProjectRemovals(answer, newerRead).rows).toEqual([[row]])
  // An older read that fails returns the rows it captured; the settled removal must still hold.
  const captured = { hosts: [host], worktrees: [row] }
  expect(withoutRemovedServerProjects(captured, olderRead).worktrees).toEqual([])
  expect(withoutRemovedServerProjects(captured, newerRead).worktrees).toEqual([row])
})
