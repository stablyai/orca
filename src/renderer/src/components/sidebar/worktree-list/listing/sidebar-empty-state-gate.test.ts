import { describe, expect, it } from 'vitest'
import { selectHasListedWorkspaces } from './sidebar-empty-state-gate'

describe('selectHasListedWorkspaces', () => {
  it('ignores session-hydrated placeholder rows until a listing is applied', () => {
    const placeholderOnly = {
      startupWorktreeRefreshCompleted: false,
      hasAppliedWorktreeListing: false,
      folderWorkspaces: [],
      worktreesByRepo: { 'remote-repo': [{ id: 'remote-repo::/saved/path', branch: '' }] }
    }
    expect(selectHasListedWorkspaces(placeholderOnly)).toBe(false)
  })
})
