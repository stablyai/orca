import { describe, expect, it } from 'vitest'
import { newWorkspaceManageProjectsRepoId } from './new-workspace-manage-projects'

describe('newWorkspaceManageProjectsRepoId', () => {
  it('uses the composer selected checkout over the icon-ranked representative', () => {
    expect(newWorkspaceManageProjectsRepoId('local-checkout', 'remote-icon-repo')).toBe(
      'local-checkout'
    )
  })

  it('falls back to the option repo only when no checkout is selected', () => {
    expect(newWorkspaceManageProjectsRepoId(null, 'remote-icon-repo')).toBe('remote-icon-repo')
    expect(newWorkspaceManageProjectsRepoId(undefined, null)).toBeNull()
  })
})
