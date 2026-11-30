import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkGit, probeGitCheckout } from './environment-doctor-git'
import { createHostEnvironmentDoctorDeps } from './environment-doctor-host'

it('checks only the fetch remote for read access and avoids inaccessible remotes for none', async () => {
  const checkout = await mkdtemp(join(tmpdir(), 'orca-doctor-git-'))
  const deps = createHostEnvironmentDoctorDeps()
  const git = (...args: string[]) => deps.run('git', args, { cwd: checkout, timeoutMs: 10_000 })
  try {
    expect((await git('init')).code).toBe(0)
    expect((await git('symbolic-ref', 'HEAD', 'refs/heads/work')).code).toBe(0)
    expect((await git('init', '--bare', 'upstream.git')).code).toBe(0)
    expect((await git('remote', 'add', 'upstream', './upstream.git')).code).toBe(0)
    expect((await git('remote', 'add', 'fork', './missing-fork.git')).code).toBe(0)
    expect((await git('config', 'branch.work.remote', 'upstream')).code).toBe(0)
    expect((await git('config', 'remote.pushDefault', 'fork')).code).toBe(0)
    const probe = await probeGitCheckout(checkout, deps)

    expect(await checkGit(probe, deps, 'read')).toMatchObject([{ id: 'git.fetch', status: 'pass' }])
    expect(await checkGit(probe, deps, 'write')).toMatchObject([
      { id: 'git.fetch', status: 'fail' }
    ])

    expect((await git('remote', 'set-url', 'upstream', './missing-upstream.git')).code).toBe(0)
    expect(await checkGit(probe, deps, 'read')).toMatchObject([{ id: 'git.fetch', status: 'fail' }])
    expect(await checkGit(probe, deps, 'none')).toEqual([])
  } finally {
    await rm(checkout, { recursive: true, force: true })
  }
})

it('uses a local tracking upstream for read access even when origin is unreachable', async () => {
  const checkout = await mkdtemp(join(tmpdir(), 'orca-doctor-git-'))
  const deps = createHostEnvironmentDoctorDeps()
  const git = (...args: string[]) => deps.run('git', args, { cwd: checkout, timeoutMs: 10_000 })
  try {
    expect((await git('init')).code).toBe(0)
    expect((await git('symbolic-ref', 'HEAD', 'refs/heads/main')).code).toBe(0)
    expect(
      (
        await git(
          '-c',
          'user.name=Orca Test',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=./no-hooks',
          'commit',
          '--allow-empty',
          '-m',
          'Initial commit'
        )
      ).code
    ).toBe(0)
    expect((await git('checkout', '-b', 'work')).code).toBe(0)
    expect((await git('branch', '--set-upstream-to=main')).code).toBe(0)
    expect((await git('remote', 'add', 'origin', './missing-origin.git')).code).toBe(0)
    expect((await git('config', 'remote.pushDefault', '.')).code).toBe(0)
    const probe = await probeGitCheckout(checkout, deps)

    expect(await checkGit(probe, deps, 'read')).toMatchObject([{ id: 'git.fetch', status: 'pass' }])
    expect(await checkGit(probe, deps, 'write')).toMatchObject([
      { id: 'git.fetch', status: 'fail' }
    ])
  } finally {
    await rm(checkout, { recursive: true, force: true })
  }
})
