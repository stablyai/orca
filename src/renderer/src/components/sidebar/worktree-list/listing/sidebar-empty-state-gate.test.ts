import { describe, expect, it } from 'vitest'
import { selectHasListedWorkspaces } from './sidebar-empty-state-gate'

describe('selectHasListedWorkspaces', () => {
  it('is false while startup listing is pending and nothing is listed', () => {
    expect(
      selectHasListedWorkspaces({
        startupWorktreeRefreshCompleted: false,
        folderWorkspaces: [],
        worktreesByRepo: {}
      })
    ).toBe(false)
  })

  it('is true once startup listing has completed, even with nothing listed', () => {
    expect(
      selectHasListedWorkspaces({
        startupWorktreeRefreshCompleted: true,
        folderWorkspaces: [],
        worktreesByRepo: {}
      })
    ).toBe(true)
  })

  it('is true as soon as one repo has been listed', () => {
    expect(
      selectHasListedWorkspaces({
        startupWorktreeRefreshCompleted: false,
        folderWorkspaces: [],
        worktreesByRepo: { 'repo-1': [] }
      })
    ).toBe(true)
  })

  it('counts loaded folder workspaces for folder-only users', () => {
    expect(
      selectHasListedWorkspaces({
        startupWorktreeRefreshCompleted: false,
        folderWorkspaces: [{ id: 'folder-1' }],
        worktreesByRepo: {}
      })
    ).toBe(true)
  })
})
