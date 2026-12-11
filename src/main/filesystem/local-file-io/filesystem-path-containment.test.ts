import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateGitRelativeFilePathAsync } from './filesystem-path-containment'

describe('validateGitRelativeFilePathAsync', () => {
  it('rejects a file under a symlinked ancestor that escapes the worktree', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-path-containment-'))
    try {
      const worktree = join(base, 'worktree')
      const outside = join(base, 'outside')
      await mkdir(worktree)
      await mkdir(outside)
      await writeFile(join(outside, 'secret.txt'), 'secret')
      await symlink(
        outside,
        join(worktree, 'link'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      await expect(validateGitRelativeFilePathAsync(worktree, 'link/secret.txt')).rejects.toThrow(
        'escapes the selected worktree'
      )
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('allows a missing file under an existing ancestor inside the worktree', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-path-containment-'))
    try {
      const worktree = join(base, 'worktree')
      await mkdir(join(worktree, 'src'), { recursive: true })
      await expect(validateGitRelativeFilePathAsync(worktree, 'src/deleted.ts')).resolves.toBe(
        join('src', 'deleted.ts')
      )
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('keeps a symlink leaf addressable only when requested', async () => {
    if (process.platform === 'win32') {
      return
    }
    const base = await mkdtemp(join(tmpdir(), 'orca-path-containment-'))
    try {
      const worktree = join(base, 'worktree')
      const outside = join(base, 'outside.txt')
      await mkdir(worktree)
      await writeFile(outside, 'secret')
      await symlink(outside, join(worktree, 'link.txt'), 'file')
      await expect(
        validateGitRelativeFilePathAsync(worktree, 'link.txt', { preserveSymlink: true })
      ).resolves.toBe('link.txt')
      await expect(validateGitRelativeFilePathAsync(worktree, 'link.txt')).rejects.toThrow(
        'escapes the selected worktree'
      )
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
