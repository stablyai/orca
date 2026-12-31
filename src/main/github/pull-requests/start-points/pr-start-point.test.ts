import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { git } from '../../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { fetchGitHubPullRequestHeadRef, fetchPrHeadTrackingRef } from './pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from './pr-start-point'
import { isPushTargetFreeForPrHead } from './settled-pr-branch'

const hostLookup = vi.hoisted(() => ({ state: 'open' }))
vi.mock('../../client/fetch/get-work-item', () => ({
  getWorkItem: async () => ({
    type: 'pr',
    branchName: 'feature',
    baseRefName: 'trunk',
    state: hostLookup.state
  })
}))

it('prefers the fetched PR head over a same-named tag and branch', async () => {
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

async function startFromServer(args: {
  branch: 'intact' | 'reused' | 'deleted'
  state?: string
  /** The host looks the PR up itself, as when it restores a lost push target. */
  unnamed?: true
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-pr-reused-branch-'))
  onTestFinished(() => removeTempDirs([root]))
  const server = join(root, 'server')
  const repoPath = join(root, 'clone')
  git(root, ['init', '--quiet', server])
  git(server, ['symbolic-ref', 'HEAD', 'refs/heads/trunk'])
  git(server, ['commit', '--allow-empty', '-m', 'base'])
  git(root, ['clone', '--quiet', server, repoPath])
  git(server, ['checkout', '--quiet', '-b', 'feature'])
  git(server, ['commit', '--allow-empty', '-m', 'PR work'])
  const prHead = git(server, ['rev-parse', 'HEAD'])
  git(server, ['update-ref', 'refs/pull/42/head', prHead])
  git(server, ['checkout', '--quiet', 'trunk'])
  if (args.branch !== 'intact') {
    git(server, ['branch', '-D', 'feature'])
  }
  if (args.branch === 'reused') {
    git(server, ['checkout', '--quiet', '-b', 'feature'])
    git(server, ['commit', '--allow-empty', '-m', 'unrelated work'])
  }
  const repo = { path: repoPath }
  const result = await resolveGitHubPrStartPoint({
    repoPath,
    prNumber: 42,
    ...(args.unnamed ? {} : { headRefName: 'feature', baseRefName: 'trunk', state: args.state }),
    resolveRemote: async () => 'origin',
    gitExec: (gitArgs) => gitExecFileAsync(gitArgs, { cwd: repoPath }),
    fetchRemoteTrackingRef: (remote, branch, base) =>
      fetchPrHeadTrackingRef(repo, remote, branch, base),
    fetchPullRequestHeadRef: (remote, prNumber, base) =>
      fetchGitHubPullRequestHeadRef(repo, remote, prNumber, base)
  })
  const branchHead =
    args.branch === 'deleted' ? null : git(server, ['rev-parse', 'refs/heads/feature'])
  const pushesToFork = await isPushTargetFreeForPrHead(
    (gitArgs) => gitExecFileAsync(gitArgs, { cwd: repoPath }),
    { remoteName: 'pr-fork', remoteUrl: server, branchName: 'feature' },
    prHead,
    true
  )
  return { result, prHead, branchHead, pushesToFork }
}

it.each(['merged', 'closed'])(
  'starts a %s PR at its own commits, off a branch that reused its name',
  async (state) => {
    const { result, prHead, pushesToFork } = await startFromServer({ branch: 'reused', state })

    // A branch name or push target here would publish onto the unrelated branch.
    expect(result).toEqual({
      baseBranch: prHead,
      headSha: prHead,
      compareBaseRef: 'refs/remotes/origin/trunk'
    })
    expect(pushesToFork).toBe(false)
  }
)

it('keeps the branch of a merged PR while it still holds the PR head', async () => {
  const { result, prHead, pushesToFork } = await startFromServer({
    branch: 'intact',
    state: 'merged'
  })

  expect(result).toMatchObject({
    baseBranch: prHead,
    branchNameOverride: 'feature',
    pushTarget: { remoteName: 'origin', branchName: 'feature' }
  })
  expect(pushesToFork).toBe(true)
})

it('starts a merged PR whose branch was deleted at its own commits', async () => {
  const { result, prHead, pushesToFork } = await startFromServer({
    branch: 'deleted',
    state: 'merged'
  })

  expect(result).toMatchObject({ baseBranch: prHead, branchNameOverride: 'feature' })
  expect(pushesToFork).toBe(true)
})

it('follows the branch when an older client sends no state', async () => {
  const { result, branchHead } = await startFromServer({ branch: 'reused' })

  expect(result).toMatchObject({ baseBranch: branchHead, branchNameOverride: 'feature' })
})

it.each(['reused', 'deleted'] as const)(
  'restores no push target for a closed PR whose branch is %s',
  async (branch) => {
    hostLookup.state = 'closed'
    const { result, prHead } = await startFromServer({ branch, unnamed: true })

    expect(result).toEqual({
      baseBranch: prHead,
      headSha: prHead,
      compareBaseRef: 'refs/remotes/origin/trunk'
    })
  }
)
