import { expect, it } from 'vitest'
import { findLostJobs, matchesPathFilter, pullRequestTrigger } from './check-moved-file-ci-jobs.mjs'

const select =
  (job, ...patterns) =>
  (file) =>
    new Map(matchesPathFilter(patterns, file) ? [[job, 'rules.mjs']] : [])
const moved = [{ basePath: 'src/runtime/dedupe.ts', file: 'src/shared/dedupe.ts' }]

it('reports a moved file until a rule starts the same job for its new path', () => {
  const before = select('server.yml', 'src/runtime/**')

  expect(findLostJobs(moved, before, before)).toEqual([
    { ...moved[0], job: 'server.yml', list: 'rules.mjs' }
  ])
  expect(findLostJobs(moved, before, () => new Map())).toHaveLength(1)
  expect(findLostJobs(moved, before, select('server.yml', 'src/shared/**'))).toEqual([])
  expect(
    findLostJobs(
      moved,
      () => new Map(),
      () => new Map()
    )
  ).toEqual([])
})

it('treats a renamed spec as the same job', () => {
  const spec = { basePath: 'tests/e2e/old.spec.ts', file: 'tests/e2e/new.spec.ts' }
  const before = select(spec.basePath, 'src/runtime/**', spec.basePath)

  expect(
    findLostJobs([spec, ...moved], before, select(spec.file, 'src/shared/**', spec.file))
  ).toEqual([])
  expect(findLostJobs([spec, ...moved], before, select(spec.file, spec.file))).toMatchObject([
    { ...moved[0], job: spec.file }
  ])
})

it('lets the last matching path pattern decide and sees dot folders, as GitHub does', () => {
  const patterns = ['src/**', '!src/**/*.test.ts', 'src/kept.test.ts', '.github/*.yml']

  expect(matchesPathFilter(patterns, 'src/a/b.ts')).toBe(true)
  expect(matchesPathFilter(patterns, 'src/a/b.test.ts')).toBe(false)
  expect(matchesPathFilter(patterns, 'src/kept.test.ts')).toBe(true)
  expect(matchesPathFilter(patterns, 'docs/a.md')).toBe(false)
  expect(matchesPathFilter(patterns, 'src/a/.fixtures/b.json')).toBe(true)
  expect(matchesPathFilter(patterns, 'src/a/.fixtures/b.test.ts')).toBe(false)
  expect(matchesPathFilter(patterns, '.github/.a.yml')).toBe(true)
})

it('accepts every form of the pull request trigger', () => {
  expect(pullRequestTrigger({ on: 'pull_request' })).toEqual({})
  expect(pullRequestTrigger({ on: ['push', 'pull_request'] })).toEqual({})
  expect(pullRequestTrigger({ on: { pull_request: null } })).toEqual({})
  expect(pullRequestTrigger({ on: { pull_request: { paths: ['src/**'] } } })).toEqual({
    paths: ['src/**']
  })
  expect(pullRequestTrigger({ on: { push: { paths: ['src/**'] } } })).toBeNull()
})
