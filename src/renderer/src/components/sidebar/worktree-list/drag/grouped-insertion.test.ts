import { it, expect } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { planGroupedInsertion } from './project-header-drag-commit'
import { planRootProjectDrop } from './root-project-order-commit'

function repo(id: string, projectGroupOrder: number): Repo {
  return {
    id,
    projectGroupOrder,
    projectGroupId: 'g',
    displayName: id,
    path: `/${id}`,
    addedAt: 1,
    badgeColor: '#fff'
  }
}
it.each([
  [0, 0],
  [1, 1 + Number.EPSILON]
])('keeps a grouped insertion between %s and %s without moving a twin elsewhere', (left, right) => {
  const siblings = [repo('a', left), repo('b', right), repo('c', right + 0.5)]
  const dragged = repo('d', 1)
  const plan = planGroupedInsertion(siblings, 1, new Map(), dragged, 'g')
  expect(plan.order).toBe(1)
  if (!plan.rebalance) {
    throw new Error('missing rebalance')
  }
  const twin = { ...repo('b', 0), projectGroupId: 'other' }
  const repos = [...siblings, dragged, twin]
  const { repoUpdates } = planRootProjectDrop({ repos, projectGroups: [] }, plan.rebalance)
  const ranks = new Map(repoUpdates.map((update) => [update.repo, update.order]))
  expect(ranks.has(twin)).toBe(false)
  expect(repos.map((row) => ranks.get(row) ?? row.projectGroupOrder)).toEqual([0, 2, 3, 1, 0])
})
it('keeps fractional insertion cheap when there is space', () => {
  expect(
    planGroupedInsertion([repo('a', 0), repo('b', 1)], 1, new Map(), repo('d', 4), 'g')
  ).toEqual({ order: 0.5 })
})
