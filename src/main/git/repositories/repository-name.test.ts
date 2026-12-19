import { describe, expect, it } from 'vitest'
import { getRepoName } from './repository-name'

describe('getRepoName', () => {
  it.each([
    { path: '/repos/orca.git', expected: 'orca' },
    { path: '/repos/orca.GIT', expected: 'orca' },
    { path: '/repos/orca.Git', expected: 'orca' },
    { path: '/repos/orca.gitx', expected: 'orca.gitx' }
  ])('returns $expected for $path', ({ path, expected }) => {
    expect(getRepoName(path)).toBe(expected)
  })
})
