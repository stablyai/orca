import { expect, it } from 'vitest'
import {
  collectActiveDashboardWorkspaces,
  type DashboardWorkspaceState
} from './dashboard-snapshot-workspaces'

it('does not duplicate a worktree when two repo entries share an id', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the metadata-free read touches only these catalog fields.
  const state = {
    repos: [
      { id: 'repo-1', displayName: 'One' },
      { id: 'repo-1', displayName: 'Two' }
    ],
    worktreesByRepo: {
      'repo-1': [{ id: 'wt-1', isArchived: false }]
    }
  } as unknown as DashboardWorkspaceState

  const workspaces = collectActiveDashboardWorkspaces(state, false)

  expect(workspaces.map((workspace) => workspace.worktree.id)).toEqual(['wt-1'])
})
