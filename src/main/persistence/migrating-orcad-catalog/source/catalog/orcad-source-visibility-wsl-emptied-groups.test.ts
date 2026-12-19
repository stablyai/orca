import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { wslMoveCutoverFixture } from '../../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence } from '../../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { visibleProjectCatalog, visibleProjectGroups } from './orcad-source-visibility'

function group(id: string, parentGroupId: string | null = null): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: null,
    parentGroupId,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0
  }
}

const repo = (id: string, projectGroupId: string): Repo => ({
  id,
  path: `/repos/${id}`,
  displayName: id,
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git',
  projectGroupId
})
const folder = (id: string, projectGroupId: string): FolderWorkspace => ({
  id,
  projectGroupId,
  name: id,
  folderPath: `/folders/${id}`,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
})

const store = {
  getProjectGroups: () => [
    group('emptied-parent'),
    group('emptied', 'emptied-parent'),
    { ...group('emptied'), connectionId: 'ssh-1' },
    group('kept-parent'),
    group('never-moved', 'kept-parent'),
    group('folder-emptied'),
    group('mixed-folder')
  ],
  getRepos: () => [
    repo('moved-1', 'emptied'),
    repo('moved-2', 'kept-parent'),
    repo('moved-3', 'mixed-folder')
  ],
  getFolderWorkspaces: () => [
    folder('moved-folder', 'folder-emptied'),
    folder('local-folder', 'mixed-folder')
  ],
  getSshTargets: () => [],
  getProjectHostSetups: () => []
}

describe('project group listings after a committed WSL move', () => {
  let userDataPath: string
  let emptyPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-emptied-groups-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-emptied-groups-none-'))
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture(
        'm0',
        'retained',
        {},
        { repoIds: ['moved-1', 'moved-2', 'moved-3'], folderWorkspaceIds: ['moved-folder'] }
      )
    )
    loadWslMoveFence(userDataPath)
  })
  afterEach(() => {
    loadWslMoveFence(emptyPath)
    rmSync(userDataPath, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  })

  it('hide only local groups the move emptied', () => {
    const expected = [
      { id: 'emptied', connectionId: 'ssh-1' },
      { id: 'kept-parent', connectionId: undefined },
      { id: 'never-moved', connectionId: undefined },
      { id: 'mixed-folder', connectionId: undefined }
    ]
    const shown = (groups: ProjectGroup[]) =>
      groups.map(({ id, connectionId }) => ({ id, connectionId }))
    const userData = () => userDataPath
    expect(shown(visibleProjectGroups(store, userData))).toEqual(expected)
    expect(shown(visibleProjectCatalog(store, userData).projectGroups)).toEqual(expected)
  })
})
