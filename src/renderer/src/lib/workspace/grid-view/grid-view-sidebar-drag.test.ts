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
      { ...row, id: 'f', executionHostId: 'local' as const },
      { ...row, id: 'f', executionHostId: 'ssh:box' as const }
    ]
  }
  expect(onlyFolderWorkspaceKeyOfProjectGroup(state, 'g', 'ssh:box')).toBe(folderWorkspaceKey('f'))
  // Without a host (a header for every host at once) two workspaces are not "only one".
  expect(onlyFolderWorkspaceKeyOfProjectGroup(state, 'g')).toBeNull()
})

it('counts an unstamped folder workspace on its project group’s host', () => {
  // The row has no host of its own; its project group lives on the SSH host.
  const state = {
    folderWorkspaces: [{ id: 'f', projectGroupId: 'g', isArchived: false }],
    projectGroups: [{ id: 'g', connectionId: 'box' }]
  }
  expect(onlyFolderWorkspaceKeyOfProjectGroup(state, 'g', 'ssh:box')).toBe(folderWorkspaceKey('f'))
  expect(onlyFolderWorkspaceKeyOfProjectGroup(state, 'g', 'local')).toBeNull()
})
