import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readWorktreeGitPath } from './worktree-git-path'

let root: string | undefined
afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'resolves a relative gitdir from the physical checkout behind a symlink',
  async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-worktree-git-path-')))
    const gitDir = join(root, 'repo', '.git', 'worktrees', 'feature')
    const checkout = join(root, 'worktrees', 'feature')
    await mkdir(gitDir, { recursive: true })
    await mkdir(checkout, { recursive: true })
    await writeFile(join(checkout, '.git'), 'gitdir: ../../repo/.git/worktrees/feature\n')
    const alias = join(root, 'alias')
    await symlink(checkout, alias)

    await expect(readWorktreeGitPath(alias, 'orca/setup-runner.sh', [])).resolves.toBe(
      join(gitDir, 'orca', 'setup-runner.sh')
    )
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps the checkout spelling as opened when the relative gitdir resolves from it',
  async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-worktree-git-path-')))
    const checkout = join(root, 'checkout')
    await mkdir(join(checkout, 'gitdata'), { recursive: true })
    await writeFile(join(checkout, '.git'), 'gitdir: gitdata\n')
    const alias = join(root, 'alias')
    await symlink(checkout, alias)

    await expect(readWorktreeGitPath(alias, 'orca/setup-runner.sh', [])).resolves.toBe(
      join(alias, 'gitdata', 'orca', 'setup-runner.sh')
    )
  }
)
