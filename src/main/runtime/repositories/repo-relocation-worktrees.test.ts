import { mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { repairLinkedWorktrees, resolveWorktreeLink } from './repo-relocation-worktrees'

it('resolves absolute and relative Git links inside the owning WSL distribution', () => {
  const base = String.raw`\\wsl.localhost\Ubuntu\home\app`
  const target = String.raw`\\wsl.localhost\Ubuntu\home\branch\.git`
  expect(resolveWorktreeLink(base, '/home/branch/.git')).toBe(target)
  expect(resolveWorktreeLink(base, '../branch/.git')).toBe(target)
  expect(() =>
    resolveWorktreeLink(base, String.raw`\\wsl.localhost\Debian\home\branch\.git`)
  ).toThrow()
  expect(() => resolveWorktreeLink(base, 'C:/branch/.git')).toThrow()
})

it('recovers physical worktree IDs through a dangling project symlink, including on retry', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-alias-')))
  try {
    const old = join(root, 'physical', 'old')
    const alias = join(root, 'alias')
    const target = join(root, 'new')
    const git = async (cwd: string, ...args: string[]) =>
      (await gitExecFileAsync(args, { cwd })).stdout.trim()
    await mkdir(old, { recursive: true })
    await git(old, 'init')
    await git(
      old,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'init'
    )
    await git(old, 'worktree', 'add', '-b', 'nested', join(old, 'wt'))
    await git(old, 'worktree', 'add', '-b', 'gone', join(old, 'gone'))
    await rm(join(old, 'gone'), { recursive: true })
    const windows = process.platform === 'win32'
    await symlink(windows ? old : join('physical', 'old'), alias, windows ? 'junction' : 'dir')
    await rename(old, target)
    const wt = join(target, 'wt')
    const repair = () => repairLinkedWorktrees(alias, target, join(target, '.git'))
    const expected = new Map([[join(old, 'wt'), wt]])
    expect(await repair()).toEqual({ moved: expected, physicalRoot: old })
    expect(resolve(wt, await git(wt, 'rev-parse', '--git-common-dir'))).toBe(join(target, '.git'))
    expect(await repair()).toEqual({ moved: expected, physicalRoot: old })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
