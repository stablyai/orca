import { expect, it } from 'vitest'
import { projectRelationsTableFixture } from '../../../../../shared/github/projects/project-relations.test-fixture'
import { filterProjectTableRowsBySelectedRepos } from './project-row-filtering'

const noLocalMatches = () => ({ origin: [], upstream: [] })

it.each([
  'is:open has:priority',
  'is:open assignee:alice,bob,carol',
  'is:open -status:Done sprint:"Sprint 42"',
  'assignee:@me'
])('keeps GitHub results for %s when their repository is absent from Orca', (filter) => {
  const table = projectRelationsTableFixture()
  table.selectedView.filter = filter
  table.rows[1].itemType = 'PULL_REQUEST'

  const visible = filterProjectTableRowsBySelectedRepos(table, noLocalMatches, true, new Set(), {
    allProjectsSelected: true
  })

  expect(visible.rows.map((row) => row.id)).toEqual(['populated', 'legacy'])
  expect(visible.totalCount).toBe(2)
})

it('respects the search override, cleared search, and explicit repository scope', () => {
  const table = projectRelationsTableFixture()
  table.rows[1].content.repository = 'acme/local'
  const local = { id: 'local', path: '/local', displayName: 'local', badgeColor: '', addedAt: 1 }
  const lookup = (slug: string | null | undefined) => ({
    origin: slug === 'acme/local' ? [local] : [],
    upstream: []
  })
  const visible = (queryOverride: string | undefined, allProjectsSelected = true) =>
    filterProjectTableRowsBySelectedRepos(table, lookup, true, new Set(['local']), {
      allProjectsSelected,
      queryOverride
    })

  expect(visible(undefined).rows.map((row) => row.id)).toEqual(['legacy'])
  expect(visible('is:open', false).rows.map((row) => row.id)).toEqual(['legacy'])
  expect(visible('is:open').rows.map((row) => row.id)).toEqual(['populated', 'legacy'])
  table.selectedView.filter = 'assignee:@me'
  expect(visible('').rows.map((row) => row.id)).toEqual(['legacy'])
  table.rows = []
  table.totalCount = 0
  expect(visible('is:closed')).toMatchObject({ rows: [], totalCount: 0 })
})
