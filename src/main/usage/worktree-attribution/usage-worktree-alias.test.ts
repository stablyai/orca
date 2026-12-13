import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createUsageWorktreeResolver } from './usage-worktree-resolver'

it('preserves the most specific registered worktree beneath a symlinked root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'usage-alias-'))
  try {
    const parent = join(root, 'parent'),
      child = join(parent, 'child'),
      alias = join(root, 'alias')
    await mkdir(child, { recursive: true })
    await symlink(parent, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const resolve = await createUsageWorktreeResolver([
      { path: alias, repoId: 'repo', worktreeId: 'parent', displayName: 'parent' },
      { path: child, repoId: 'repo', worktreeId: 'child', displayName: 'child' }
    ])
    expect(resolve(join(alias, 'child', 'src'))?.worktreeId).toBe('child')
    expect(resolve(join(child, 'src'))?.worktreeId).toBe('child')
    expect(resolve(join(alias, 'other'))?.worktreeId).toBe('parent')
    expect(resolve(join(root, 'outside'))).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
