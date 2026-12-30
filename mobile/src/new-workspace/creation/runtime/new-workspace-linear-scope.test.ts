import { expect, it } from 'vitest'
import { newWorkspaceLinearWorkspaceId } from './new-workspace-linear-scope'

it('keeps an explicit all-workspaces Linear selection for the create sheet', () => {
  expect(
    newWorkspaceLinearWorkspaceId({
      selectedWorkspaceId: 'all',
      activeWorkspaceId: 'workspace-1',
      workspaces: [{ id: 'workspace-1' }, { id: 'workspace-2' }]
    })
  ).toBe('all')
})

it('falls back to the active workspace and then the first connected workspace', () => {
  expect(newWorkspaceLinearWorkspaceId({ activeWorkspaceId: 'workspace-1' })).toBe('workspace-1')
  expect(newWorkspaceLinearWorkspaceId({ workspaces: [{ id: 'workspace-2' }] })).toBe('workspace-2')
  expect(newWorkspaceLinearWorkspaceId(undefined)).toBeNull()
})
