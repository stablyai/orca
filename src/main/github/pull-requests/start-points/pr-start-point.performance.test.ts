import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { fetchPrHeadTrackingRef } from './pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from './pr-start-point'

it('refreshes the PR head and review target in one fetch and tolerates a deleted target', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-review-fetch-'))
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  try {
    git('init', '-q')
    git('remote', 'add', 'origin', '.')
    git('config', 'user.name', 'test')
    git('config', 'user.email', 'test@example.org')
    git('config', 'commit.gpgSign', 'false')
    git('commit', '--allow-empty', '-qm', 'base')
    git('branch', 'review-target')
    const base = git('rev-parse', 'HEAD')
    git('commit', '--allow-empty', '-qm', 'head')
    git('branch', 'review-head')
    let fetches = 0
    const resolve = () =>
      resolveGitHubPrStartPoint({
        repoPath: cwd,
        prNumber: 42,
        headRefName: 'review-head',
        baseRefName: 'review-target',
        resolveRemote: async () => 'origin',
        gitExec: (args) => gitExecFileAsync(args, { cwd }),
        fetchRemoteTrackingRef: (remote, branch, baseRefspec) => {
          fetches++
          return fetchPrHeadTrackingRef({ path: cwd }, remote, branch, { baseRefspec })
        },
        fetchPullRequestHeadRef: async () => {
          throw new Error('Unexpected fork fallback')
        }
      })
    const expected = {
      baseBranch: git('rev-parse', 'HEAD'),
      compareBaseRef: 'refs/remotes/origin/review-target'
    }
    expect(await resolve()).toMatchObject(expected)
    expect(fetches).toBe(1)
    expect(git('rev-parse', expected.compareBaseRef)).toBe(base)
    git('branch', '-D', 'review-target')
    expect(await resolve()).toMatchObject(expected)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
