// A Sync after a rebase would push the replaced commits back to the remote.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { getEffectiveGitUpstreamStatus } from '../../../../src/shared/git/remotes/git-effective-upstream'
import type { SendMobileGitRequest } from './mobile-git-request'
import { runMobileGitSyncSteps } from './use-mobile-git-requests'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' }).trim()
}

function commitFile(cwd: string, name: string): void {
  writeFileSync(join(cwd, name), `${name}\n`)
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-qm', name)
}

function publishedBranch(): { root: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'orca-mobile-sync-'))
  roots.push(root)
  const repo = join(root, 'repo')
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(root, 'clone', '-q', 'origin.git', 'repo')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'checkout', '-q', '-B', 'main')
  commitFile(repo, 'base')
  git(repo, 'push', '-qu', 'origin', 'main')
  git(repo, 'checkout', '-qb', 'feat')
  commitFile(repo, 'one')
  git(repo, 'push', '-qu', 'origin', 'feat')
  return { root, repo }
}

function hostFor(repo: string): SendMobileGitRequest {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync steps check each reply with their own schema
  return (async (method: string): Promise<unknown> => {
    switch (method) {
      case 'git.fetch':
        return git(repo, 'fetch', '-q')
      case 'git.pull':
        return git(repo, 'pull', '-q', '--no-rebase', '--no-edit')
      case 'git.push':
        return git(repo, 'push', '-q')
      case 'git.upstreamStatus':
        return await getEffectiveGitUpstreamStatus(
          async (args) => ({ stdout: git(repo, ...args) }),
          // `git cherry` marks a commit with `-` when HEAD has the same change.
          async (upstream) => ({
            behindCommitsArePatchEquivalent: !git(repo, 'cherry', 'HEAD', upstream).includes('+')
          })
        )
      default:
        throw new Error(method)
    }
  }) as SendMobileGitRequest
}

it('stops before pulling old copies of rebased commits, and still syncs with a teammate', async () => {
  const rebased = publishedBranch()
  git(rebased.repo, 'checkout', '-q', 'main')
  commitFile(rebased.repo, 'main-moves-on')
  git(rebased.repo, 'checkout', '-q', 'feat')
  git(rebased.repo, 'rebase', '-q', 'main')
  const before = git(rebased.repo, 'rev-parse', 'HEAD', 'origin/feat')

  const stops: unknown[] = []
  const onSyncStopped = (upstream: unknown) => stops.push(upstream)
  await expect(
    runMobileGitSyncSteps(hostFor(rebased.repo), onSyncStopped, 'refs/heads/feat')
  ).rejects.toThrow('origin/feat')
  expect(git(rebased.repo, 'rev-parse', 'HEAD', 'origin/feat')).toBe(before)
  expect(stops).toMatchObject([{ upstreamName: 'origin/feat', ahead: 2, behind: 1 }])

  const shared = publishedBranch()
  git(shared.root, 'clone', '-qb', 'feat', 'origin.git', 'teammate')
  commitFile(join(shared.root, 'teammate'), 'theirs')
  git(join(shared.root, 'teammate'), 'push', '-q')
  commitFile(shared.repo, 'mine')

  await runMobileGitSyncSteps(hostFor(shared.repo), onSyncStopped, 'refs/heads/feat')
  expect(
    git(shared.repo, 'log', '--no-merges', '--format=%s', 'origin/feat').split('\n').sort()
  ).toEqual(['base', 'mine', 'one', 'theirs'])
  expect(stops).toHaveLength(1)
})
