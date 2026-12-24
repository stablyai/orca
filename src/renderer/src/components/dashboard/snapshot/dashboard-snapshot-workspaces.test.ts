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

it('keeps the same worktree id on different execution hosts', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the metadata-free read touches only these catalog fields.
  const state = {
    repos: [{ id: 'repo-1', displayName: 'One' }],
    worktreesByRepo: {
      'repo-1': [
        { id: 'wt-1', isArchived: false, hostId: 'local' },
        { id: 'wt-1', isArchived: false, hostId: 'runtime:env-b' }
      ]
    }
  } as unknown as DashboardWorkspaceState

  expect(
    collectActiveDashboardWorkspaces(state, false).map((workspace) => workspace.worktree.hostId)
  ).toEqual(['local', 'runtime:env-b'])
})
