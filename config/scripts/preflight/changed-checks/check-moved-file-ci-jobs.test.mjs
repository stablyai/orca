import { expect, it } from 'vitest'
import { findLostJobs, matchesPathFilter } from './check-moved-file-ci-jobs.mjs'

const jobs = (patterns) =>
  new Map([['server', { list: 'server.yml', starts: (file) => matchesPathFilter(patterns, file) }]])
const moved = [{ basePath: 'src/runtime/dedupe.ts', file: 'src/shared/dedupe.ts' }]

it('reports a moved file until the list names its new folder, even when the old entry is gone', () => {
  const before = jobs(['src/runtime/**'])

  expect(findLostJobs(moved, before, jobs(['src/runtime/**']))).toEqual([
    { ...moved[0], job: 'server', list: 'server.yml' }
  ])
  expect(findLostJobs(moved, before, jobs(['src/other/**']))).toHaveLength(1)
  expect(findLostJobs(moved, before, jobs(['src/runtime/**', 'src/shared/**']))).toEqual([])
  expect(findLostJobs(moved, jobs(['src/other/**']), jobs(['src/other/**']))).toEqual([])
})

it('lets the last matching path pattern decide, as GitHub does', () => {
  const patterns = ['src/**', '!src/**/*.test.ts', 'src/kept.test.ts']

  expect(matchesPathFilter(patterns, 'src/a/b.ts')).toBe(true)
  expect(matchesPathFilter(patterns, 'src/a/b.test.ts')).toBe(false)
  expect(matchesPathFilter(patterns, 'src/kept.test.ts')).toBe(true)
  expect(matchesPathFilter(patterns, 'docs/a.md')).toBe(false)
})
