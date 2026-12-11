import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NestedRepositoryOutsideRootError,
  resolveNestedRepositoryPath
} from './nested-repository-path'

describe('resolveNestedRepositoryPath', () => {
  const root = resolve(join('fixtures', 'root'))

  it('resolves a repository nested under the authorizing worktree', async () => {
    const nested = join(root, 'packages', 'repo')
    await expect(resolveNestedRepositoryPath(root, nested)).resolves.toBe(resolve(nested))
  })

  it('refuses a repository that escapes the worktree', async () => {
    const outside = join(root, '..', 'outside')
    await expect(resolveNestedRepositoryPath(root, outside)).rejects.toThrow(
      NestedRepositoryOutsideRootError
    )
    await expect(resolveNestedRepositoryPath(root, resolve('/'))).rejects.toThrow(
      NestedRepositoryOutsideRootError
    )
  })

  it('does not treat a sibling sharing the name prefix as inside', async () => {
    const sibling = `${root}-other`
    await expect(resolveNestedRepositoryPath(root, sibling)).rejects.toThrow(
      NestedRepositoryOutsideRootError
    )
  })

  it('refuses a repository reached through a symlinked ancestor', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-nested-path-'))
    try {
      const worktree = join(base, 'worktree')
      const outside = join(base, 'outside')
      await mkdir(worktree)
      await mkdir(outside)
      await symlink(
        outside,
        join(worktree, 'link'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      await expect(resolveNestedRepositoryPath(worktree, join(worktree, 'link'))).rejects.toThrow(
        NestedRepositoryOutsideRootError
      )
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('accepts a symlinked ancestor that resolves inside the worktree', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-nested-path-'))
    try {
      const worktree = join(base, 'worktree')
      const nested = join(worktree, 'packages', 'repo')
      await mkdir(nested, { recursive: true })
      await symlink(
        nested,
        join(worktree, 'link'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      await expect(resolveNestedRepositoryPath(worktree, join(worktree, 'link'))).resolves.toBe(
        resolve(nested)
      )
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
