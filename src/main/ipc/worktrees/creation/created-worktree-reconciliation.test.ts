import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { git } from '../../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { resolveCreatedWorktree } from './created-worktree-reconciliation'

let root = ''

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'finds a checkout created through a symlinked path when a hook switched its branch',
  async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-created-worktree-')))
    mkdirSync(join(root, 'real', 'repo'), { recursive: true })
    symlinkSync(join(root, 'real'), join(root, 'link'))
    const repoPath = join(root, 'link', 'repo')
    const worktreePath = join(root, 'link', 'feature')
    git(repoPath, ['init', '-q'])
    git(repoPath, ['commit', '-q', '--allow-empty', '-m', 'initial'])
    git(repoPath, ['worktree', 'add', '-q', '-b', 'feature', worktreePath])
    git(worktreePath, ['switch', '-q', '-c', 'switched-by-hook'])

    const { created } = await resolveCreatedWorktree(repoPath, worktreePath, 'feature')

    expect(created).toMatchObject({
      path: join(root, 'real', 'feature'),
      branch: 'refs/heads/switched-by-hook'
    })
  }
)
