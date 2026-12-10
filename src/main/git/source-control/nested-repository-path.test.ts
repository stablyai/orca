import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NestedRepositoryOutsideRootError,
  resolveNestedRepositoryPath
} from './nested-repository-path'

describe('resolveNestedRepositoryPath', () => {
  const root = resolve(join('fixtures', 'root'))

  it('resolves a repository nested under the authorizing worktree', () => {
    const nested = join(root, 'packages', 'repo')
    expect(resolveNestedRepositoryPath(root, nested)).toBe(resolve(nested))
  })

  it('refuses a repository that escapes the worktree', () => {
    const outside = join(root, '..', 'outside')
    expect(() => resolveNestedRepositoryPath(root, outside)).toThrow(
      NestedRepositoryOutsideRootError
    )
    expect(() => resolveNestedRepositoryPath(root, resolve('/'))).toThrow(
      NestedRepositoryOutsideRootError
    )
  })

  it('does not treat a sibling sharing the name prefix as inside', () => {
    const sibling = `${root}-other`
    expect(() => resolveNestedRepositoryPath(root, sibling)).toThrow(
      NestedRepositoryOutsideRootError
    )
  })
})
