import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { selectProjectGroup } from './folder-workspace-project-group'

function makeGroup(
  overrides: Partial<ProjectGroup> & Pick<ProjectGroup, 'id' | 'name'>
): ProjectGroup {
  return {
    parentPath: '/work/group',
    parentGroupId: null,
    createdFrom: 'folder-scan',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('selectProjectGroup', () => {
  it('prefers an exact id over another group named like that id', () => {
    const groups = [
      makeGroup({ id: 'pg-other', name: 'pg-exact' }),
      makeGroup({ id: 'pg-exact', name: 'Alpha' })
    ]
    expect(selectProjectGroup(groups, 'pg-exact').id).toBe('pg-exact')
  })

  it('matches a unique name case-insensitively after trimming', () => {
    const groups = [makeGroup({ id: 'pg-1', name: 'Core Platform' })]
    expect(selectProjectGroup(groups, '  core platform ').id).toBe('pg-1')
  })

  it('refuses an ambiguous group name and lists every matching group id', () => {
    const groups = [
      makeGroup({ id: 'pg-a', name: 'Services', parentPath: '/work/a' }),
      makeGroup({ id: 'pg-b', name: 'services', parentPath: '/work/b' })
    ]
    expect(() => selectProjectGroup(groups, 'Services')).toThrowError(
      expect.objectContaining({
        code: 'invalid_argument',
        data: expect.objectContaining({
          knownProjectGroups: [
            { id: 'pg-a', name: 'Services', hostId: 'local', parentPath: '/work/a' },
            { id: 'pg-b', name: 'services', hostId: 'local', parentPath: '/work/b' }
          ]
        })
      })
    )
  })

  it('disambiguates duplicate names by host and refuses host mismatches', () => {
    const groups = [
      makeGroup({ id: 'pg-local', name: 'Platform', parentPath: '/local/platform' }),
      makeGroup({
        id: 'pg-ssh',
        name: 'Platform',
        connectionId: 'box-1',
        parentPath: '/remote/platform'
      })
    ]
    expect(
      selectProjectGroup(groups, 'Platform', { kind: 'ssh', id: 'ssh:box-1', targetId: 'box-1' }).id
    ).toBe('pg-ssh')
    expect(() =>
      selectProjectGroup(groups, 'pg-local', { kind: 'ssh', id: 'ssh:box-1', targetId: 'box-1' })
    ).toThrowError(expect.objectContaining({ code: 'invalid_argument' }))
  })

  it('throws selector_not_found for an unknown group', () => {
    const groups = [makeGroup({ id: 'pg-1', name: 'Alpha' })]
    expect(() => selectProjectGroup(groups, 'missing')).toThrowError(
      expect.objectContaining({ code: 'selector_not_found' })
    )
  })
})
