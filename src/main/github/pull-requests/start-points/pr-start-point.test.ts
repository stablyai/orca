import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { git } from '../../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { fetchGitHubPullRequestHeadRef, fetchPrHeadTrackingRef } from './pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from './pr-start-point'

it('prefers the fetched PR head over a same-named tag and branch', async ({ onTestFinished }) => {
  const repoPath = await mkdtemp(join(tmpdir(), 'orca-pr-start-point-'))
  onTestFinished(() => removeTempDirs([repoPath]))
  const repo = { path: repoPath }
  git(repoPath, ['init', '--quiet'])
  git(repoPath, ['symbolic-ref', 'HEAD', 'refs/heads/feature'])
  git(repoPath, ['commit', '--allow-empty', '-m', 'base'])
  git(repoPath, ['tag', 'origin/feature'])
  git(repoPath, ['branch', 'origin/feature'])
  git(repoPath, ['commit', '--allow-empty', '-m', 'PR head'])
  const prHead = git(repoPath, ['rev-parse', 'HEAD'])
  git(repoPath, ['remote', 'add', 'origin', '.'])

  const result = await resolveGitHubPrStartPoint({
    repoPath,
    prNumber: 42,
    headRefName: 'feature',
    resolveRemote: async () => 'origin',
    gitExec: (args) => gitExecFileAsync(args, { cwd: repoPath }),
    fetchRemoteTrackingRef: (remote, branch, base) =>
      fetchPrHeadTrackingRef(repo, remote, branch, base),
    fetchPullRequestHeadRef: (remote, prNumber, base) =>
      fetchGitHubPullRequestHeadRef(repo, remote, prNumber, base)
  })

  expect(result).toMatchObject({ baseBranch: prHead, headSha: prHead })
})
