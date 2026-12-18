import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { searchBranchRefSnapshot } from './branch-ref-snapshot'

function init(path: string, branch: string): void {
  execFileSync('git', ['init', '-b', branch, path], { stdio: 'ignore' })
  execFileSync(
    'git',
    [
      '-C',
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '--no-gpg-sign',
      '--allow-empty',
      '-m',
      'seed'
    ],
    { stdio: 'ignore' }
  )
}

it('never returns enclosing branches after a nested member loses its own checkout', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'orca-member-root-'))
  const child = join(parent, 'child')
  const search = () => searchBranchRefSnapshot(child, '', 10, { requireCheckoutRoot: true })
  try {
    init(parent, 'parent-only')
    init(child, 'child-only')
    expect((await search()).map((ref) => ref.refName)).toEqual(['refs/heads/child-only'])

    await rm(join(child, '.git'), { recursive: true })
    expect((await searchBranchRefSnapshot(child, '', 10)).map((ref) => ref.refName)).toEqual([
      'refs/heads/parent-only'
    ])
    await expect(search()).rejects.toThrow()
    await mkdir(join(child, '.git'))
    await expect(search()).rejects.toThrow()
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

it('checks Git ownership even for cached branches of a linked member checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-member-owner-'))
  const member = join(root, 'linked member')
  const search = () => searchBranchRefSnapshot(member, '', 10, { requireCheckoutRoot: true })
  try {
    init(root, 'main')
    execFileSync('git', ['-C', root, 'worktree', 'add', '-b', 'feature', member], {
      stdio: 'ignore'
    })
    expect((await search()).map((ref) => ref.refName)).toContain('refs/heads/feature')

    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty-config'))
    vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
    await expect(search()).rejects.toThrow()
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
