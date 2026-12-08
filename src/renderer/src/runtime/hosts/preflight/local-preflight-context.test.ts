import { expect, it } from 'vitest'
import { makeFolderWorkspace } from '../../../store/folder-workspaces/folder-workspace.test-fixture'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getLocalProjectExecutionRuntimeContext } from './local-preflight-context'

const repo = (id: string): Repo => ({
  id,
  path: `C:\\dev\\mono\\${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  projectGroupId: 'g'
})
const group: ProjectGroup = {
  id: 'g',
  name: 'g',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

it('applies the global WSL default to a local folder workspace that spans several repos', () => {
  const folder = makeFolderWorkspace({ id: 'fw', folderPath: 'C:\\dev\\mono', projectGroupId: 'g' })
  const worktreeId = folderWorkspaceKey(folder.id)
  const state = {
    activeRepoId: null,
    activeWorktreeId: worktreeId,
    projects: [],
    repos: [repo('a'), repo('b')],
    worktreesByRepo: {},
    folderWorkspaces: [folder],
    projectGroups: [group],
    settings: createGlobalSettingsFixture({
      localWindowsRuntimeDefault: { kind: 'wsl', distro: 'Ubuntu' }
    })
  }

  expect(
    getLocalProjectExecutionRuntimeContext(state, worktreeId, 'win32', {
      wslAvailable: true,
      availableWslDistros: ['Ubuntu']
    })
  ).toMatchObject({
    status: 'resolved',
    runtime: { kind: 'wsl', distro: 'Ubuntu', reason: 'global-default' }
  })
})
