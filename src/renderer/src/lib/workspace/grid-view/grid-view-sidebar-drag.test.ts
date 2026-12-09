import { expect, it } from 'vitest'
import {
  onlyFolderWorkspaceKeyOfProjectGroup,
  onlyWorkspaceIdOfRepoOnHost
} from './grid-view-sidebar-drag'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

it('counts a project’s workspaces on the header’s own host', () => {
  // One repo listed on this computer and on an SSH host, one workspace on each (rows carry their host).
  const state = {
    worktreesByRepo: {
      r: [
        { id: 'r::/local', hostId: 'local' as const },
        { id: 'r::/remote', hostId: 'ssh:box' as const }
      ]
    }
  }
  expect(onlyWorkspaceIdOfRepoOnHost(state, { id: 'r' })).toBe('r::/local')
  expect(onlyWorkspaceIdOfRepoOnHost(state, { id: 'r', connectionId: 'box' })).toBe('r::/remote')
})

it('counts a folder project’s workspaces on the header’s own host', () => {
  const row = { projectGroupId: 'g', isArchived: false }
  const state = {
    folderWorkspaces: [
      { ...row, id: 'f', executionHostId: 'local' },
      { ...row, id: 'f', executionHostId: 'ssh:box' }
    ]
  }
  expect(onlyFolderWorkspaceKeyOfProjectGroup(state, 'g', 'ssh:box')).toBe(folderWorkspaceKey('f'))
  // Without a host (a header for every host at once) two workspaces are not "only one".
  expect(onlyFolderWorkspaceKeyOfProjectGroup(state, 'g')).toBeNull()
})
