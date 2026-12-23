import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { createProjectGroup } from '../../shared/project/groups/project-groups'
import { createNestedProjectGroupResolver } from './nested-repo-import'

function importGroups(parentPath: string, repoPaths: string[]): ProjectGroup[] {
  const resolver = createNestedProjectGroupResolver({
    parentPath,
    groupName: '',
    mode: 'group',
    repoPaths,
    createGroup: (input) => createProjectGroup({ ...input, tabOrder: 0 })
  })
  for (const repoPath of repoPaths) {
    resolver.getGroupForRepo(repoPath)
  }
  return resolver.getCreatedGroups()
}

describe('createNestedProjectGroupResolver folder paths', () => {
  it('names a POSIX folder group after the folder, keeping a literal backslash', () => {
    const groups = importGroups('/work/client\\v2', ['/work/client\\v2/apps/api'])
    expect(groups.map((group) => [group.name, group.parentPath])).toEqual([
      ['client\\v2', '/work/client\\v2']
    ])
  })

  it('keeps a literal backslash in a POSIX folder scope instead of splitting it', () => {
    const groups = importGroups('/work/parent', [
      '/work/parent/client\\v2/api',
      '/work/parent/client\\v2/web'
    ])
    expect(groups.map((group) => [group.name, group.parentPath])).toEqual([
      ['parent', '/work/parent'],
      ['client\\v2', '/work/parent/client\\v2']
    ])
  })

  it('still folds separators for a Windows-spelled folder', () => {
    const groups = importGroups('C:\\work\\client', ['C:\\work\\client\\apps\\api'])
    expect(groups.map((group) => [group.name, group.parentPath])).toEqual([
      ['client', 'C:/work/client']
    ])
  })
})
