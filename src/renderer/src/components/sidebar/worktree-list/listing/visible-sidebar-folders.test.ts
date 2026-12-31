// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  makeFolderWorkspace,
  makeProjectGroup
} from '../../workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { repo } from '../grouping/worktree-list-groups-test-fixtures'
import { visibleSidebarFolders } from './use-host-visible-scope'

it('filters unrelated folder workspaces in visibleSidebarFolders and restores them when cleared', () => {
  const groupA = { ...makeProjectGroup(), id: 'pg-a' }
  const groupB = { ...makeProjectGroup(), id: 'pg-b' }
  const repoA = { ...repo, id: 'repo-a', projectGroupId: groupA.id }
  const repoB = { ...repo, id: 'repo-b', projectGroupId: groupB.id }
  const folderA = makeFolderWorkspace({ id: 'fw-a', projectGroupId: groupA.id })
  const folderB = makeFolderWorkspace({ id: 'fw-b', projectGroupId: groupB.id })

  const filtered = visibleSidebarFolders(
    [folderA, folderB],
    [groupA, groupB],
    null,
    'local',
    undefined,
    undefined,
    { filterRepoIds: [repoA.id], repos: [repoA, repoB] }
  )
  expect(filtered.map((folder) => folder.id)).toEqual(['fw-a'])

  const cleared = visibleSidebarFolders(
    [folderA, folderB],
    [groupA, groupB],
    null,
    'local',
    undefined,
    undefined,
    { filterRepoIds: [], repos: [repoA, repoB] }
  )
  expect(cleared.map((folder) => folder.id)).toEqual(['fw-a', 'fw-b'])
})
