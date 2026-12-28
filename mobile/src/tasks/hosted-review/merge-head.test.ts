import { expect, it } from 'vitest'
import { itemMergeHead } from './merge-head'

const github = (source: object) =>
  ({
    provider: 'github',
    source: { type: 'pr', number: 7, repoId: 'r1', url: 'https://github.com/o/r/pull/7', ...source }
  }) as never
const gitlab = { provider: 'gitlab', source: { type: 'mr', number: 7, repoId: 'r1' } } as never
const loaded = (detail: object) => detail as never

it('holds a merge back until the commit on screen is known', () => {
  expect(itemMergeHead(gitlab, null)).toBeNull()
  expect(itemMergeHead(gitlab, loaded({ provider: 'gitlab', headSha: 'h1' }))).toEqual({
    headSha: 'h1'
  })
  expect(itemMergeHead(github({}), null)).toBeNull()
  // Details still shown for another pull request do not count.
  expect(
    itemMergeHead(github({}), loaded({ provider: 'github', targetKey: 'other', headSha: 'h2' }))
  ).toBeNull()
  expect(itemMergeHead(github({ headSha: 'listed' }), null)).toEqual({ headSha: 'listed' })
})
