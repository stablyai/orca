import { describe, expect, it } from 'vitest'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Row } from '../../../../../../shared/sidebar-list/row-types'
import { buildRows } from '../grouping/build-rows.test-fixture'
import { sectionHeaderHasChildRows } from './header-event-guards'

const repo = (id: string, projectGroupId?: string): Repo => ({
  id,
  path: `/repos/${id}`,
  displayName: id,
  badgeColor: '#6366f1',
  addedAt: 0,
  projectGroupId
})

const group = (id: string, parentGroupId: string | null): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
})

function hasChildRows(rows: Row[], key: string): boolean {
  return sectionHeaderHasChildRows(
    rows,
    rows.findIndex((row) => row.type === 'header' && row.key === key)
  )
}

function emptyProjectRows(repos: Repo[], projectGroups: ProjectGroup[] = [], pending = false) {
  return buildRows(
    'repo',
    [],
    new Map(repos.map((entry) => [entry.id, entry])),
    null,
    new Set(),
    undefined,
    undefined,
    'manual',
    {},
    undefined,
    false,
    undefined,
    projectGroups,
    new Set(repos.map((entry) => entry.id)),
    new Map(),
    new Map(),
    pending ? [{ creationId: 'c1', repoId: 'r1' }] : []
  )
}

describe('sectionHeaderHasChildRows', () => {
  it('counts a pending create under an empty project header, which its count excludes', () => {
    expect(hasChildRows(emptyProjectRows([repo('r1')]), 'repo:r1')).toBe(false)
    expect(hasChildRows(emptyProjectRows([repo('r1')], [], true), 'repo:r1')).toBe(true)
  })

  it('counts a nested group header under an empty project group but not a following sibling', () => {
    const rows = emptyProjectRows([repo('r1')], [group('g1', null), group('g2', 'g1')])
    expect(hasChildRows(rows, 'project-group:g1')).toBe(true)
    expect(hasChildRows(rows, 'project-group:g2')).toBe(false)
  })
})
