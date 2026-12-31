import { describe, expect, it } from 'vitest'
import { buildProjectSectionCatalog } from './project-section-catalog'

describe('buildProjectSectionCatalog', () => {
  it('does not expose project groups owned by an unlisted host', () => {
    const catalog = buildProjectSectionCatalog(
      {
        repos: [],
        projects: [],
        setups: [],
        projectOrderBy: 'manual',
        projectGroups: [
          {
            id: 'remote-group',
            name: 'Remote',
            parentPath: null,
            executionHostId: 'ssh:remote',
            parentGroupId: null,
            createdFrom: 'manual',
            tabOrder: 0,
            isCollapsed: false,
            color: null,
            createdAt: 0,
            updatedAt: 0
          }
        ]
      },
      [],
      [],
      null,
      'manual',
      ['ssh:remote']
    )

    expect(catalog.projectGroups).toEqual([])
  })
})
