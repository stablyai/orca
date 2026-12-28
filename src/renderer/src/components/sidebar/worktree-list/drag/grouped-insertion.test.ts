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
  const plan = planGroupedInsertion(siblings, 1, new Map(), dragged, 'g', siblings)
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
    planGroupedInsertion([repo('a', 0), repo('b', 1)], 1, new Map(), repo('d', 4), 'g', [])
  ).toEqual({ order: 0.5 })
})

it.each([false, true])(
  'retains hidden siblings when rebalancing a filtered group (same group: %s)',
  (sameGroup) => {
    const a = repo('a', 100)
    const b = repo('b', 100)
    const moved = repo('m', 25)
    const hidden = repo('hidden', 50)
    const middle = repo('middle', 100)
    const end = repo('end', 110)
    const members = [end, a, middle, b, hidden, ...(sameGroup ? [moved] : [])]
    const plan = planGroupedInsertion([a, b], 1, new Map(), moved, 'g', members)
    if (!plan.rebalance) {
      throw new Error('missing rebalance')
    }
    const repos = [end, a, middle, b, hidden, { ...moved, projectGroupOrder: plan.order }]
    const { repoUpdates } = planRootProjectDrop({ repos, projectGroups: [] }, plan.rebalance)
    const ranks = new Map(repoUpdates.map((update) => [update.repo, update.order]))
    const rank = (row: Repo) => ranks.get(row) ?? row.projectGroupOrder ?? Infinity
    expect(repos.sort((x, y) => rank(x) - rank(y)).map((row) => row.id)).toEqual([
      'hidden',
      'a',
      'middle',
      'm',
      'b',
      'end'
    ])
  }
)

it('counts paired copies once and respects the displayed order of tied headers', () => {
  const a = repo('a', 100)
  const b = repo('b', 100)
  const remote = { ...a, executionHostId: 'runtime:lab' as const }
  const hidden = { ...repo('h', 0), projectGroupOrder: undefined }
  const plan = planGroupedInsertion([b, a], 1, new Map([['h', 0]]), repo('m', 7), 'g', [
    a,
    remote,
    hidden,
    b
  ])
  expect(plan.rebalance?.visibleKeys).toEqual(['h', 'b', 'a'])
  expect(plan.order).toBe(2)
})
