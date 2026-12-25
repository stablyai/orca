import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runWithGitFetchHeadLock } from '#shared/git/fetch/git-fetch-head-lock'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { runRemoteTrackingBaseFetch } from './runtime-remote-tracking-base-fetch'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

const base = {
  remote: 'origin',
  branch: 'main',
  ref: 'refs/remotes/origin/main',
  base: 'origin/main'
}

it('stops waiting for a held fetch lock at its deadline, then fetches once it is free', async () => {
  const repoPath = await mkdtemp(join(tmpdir(), 'orca-base-fetch-'))
  roots.push(repoPath)
  const git = async (...args: string[]) =>
    (await gitExecFileAsync(args, { cwd: repoPath })).stdout.trim()
  await git('init', '--quiet')
  await git('symbolic-ref', 'HEAD', 'refs/heads/main')
  await git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'base')
  await git('remote', 'add', 'origin', repoPath)

  await runWithGitFetchHeadLock(repoPath, undefined, () =>
    expect(
      runRemoteTrackingBaseFetch(
        repoPath,
        base,
        { admissionSignal: AbortSignal.timeout(100) },
        30_000
      )
    ).rejects.toThrow('aborted')
  )
  await expect(git('rev-parse', '--verify', base.ref)).rejects.toThrow()

  await runRemoteTrackingBaseFetch(repoPath, base, {}, 30_000)
  expect(await git('rev-parse', base.ref)).toBe(await git('rev-parse', 'main'))
})
