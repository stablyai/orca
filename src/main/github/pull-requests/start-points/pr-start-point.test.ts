import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { git } from '../../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { fetchGitHubPullRequestHeadRef, fetchPrHeadTrackingRef } from './pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from './pr-start-point'

const hostLookup = vi.hoisted(() => ({ headSha: '' }))
vi.mock('../../client/fetch/get-work-item', () => ({
  getWorkItem: async () => ({
    type: 'pr',
    state: 'merged',
    branchName: 'feature',
    baseRefName: 'trunk',
    headSha: hostLookup.headSha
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

/** PR 42 is open from `feature` on this server. */
async function serverWithPullRequest() {
  const root = await mkdtemp(join(tmpdir(), 'orca-pr-reused-branch-'))
  onTestFinished(() => removeTempDirs([root]))
  const server = join(root, 'server')
  const repo = { path: join(root, 'clone') }
  git(root, ['init', '--quiet', server])
  git(server, ['symbolic-ref', 'HEAD', 'refs/heads/trunk'])
  git(server, ['commit', '--allow-empty', '-m', 'base'])
  git(root, ['clone', '--quiet', server, repo.path])
  git(server, ['checkout', '--quiet', '-b', 'feature'])
  const commit = (message: string): string => {
    git(server, ['commit', '--allow-empty', '-m', message])
    return git(server, ['rev-parse', 'HEAD'])
  }
  const setPullHead = (sha: string) => git(server, ['update-ref', 'refs/pull/42/head', sha])
  const reuseBranchName = (): string => {
    git(server, ['checkout', '--quiet', 'trunk'])
    git(server, ['branch', '-D', 'feature'])
    git(server, ['checkout', '--quiet', '-b', 'feature'])
    return commit('unrelated work')
  }
  const prHead = commit('PR work')
  setPullHead(prHead)
  const start = (
    seen: { state?: string; headSha?: string; headRefName?: string },
    pullFetchFails = false
  ) =>
    resolveGitHubPrStartPoint({
      repoPath: repo.path,
      prNumber: 42,
      headRefName: 'feature',
      baseRefName: 'trunk',
      ...seen,
      resolveRemote: async () => 'origin',
      gitExec: (args) => gitExecFileAsync(args, { cwd: repo.path }),
      fetchRemoteTrackingRef: (remote, branch, base) =>
        fetchPrHeadTrackingRef(repo, remote, branch, base),
      fetchPullRequestHeadRef: async (remote, prNumber, base) => {
        if (pullFetchFails) {
          throw new Error('fatal: unable to access: Could not resolve host: github.com')
        }
        return fetchGitHubPullRequestHeadRef(repo, remote, prNumber, base)
      }
    })
  return { server, clone: repo.path, prHead, commit, setPullHead, reuseBranchName, start }
}

const onBranch = (sha: string) => ({
  baseBranch: sha,
  headSha: sha,
  compareBaseRef: 'refs/remotes/origin/trunk',
  branchNameOverride: 'feature',
  pushTarget: { remoteName: 'origin', branchName: 'feature' }
})

it('starts a merged PR at its own commits, off a branch that reused its name', async () => {
  const state = 'merged'
  const { prHead, reuseBranchName, start } = await serverWithPullRequest()
  const unrelated = reuseBranchName()

  // A branch name or push target here would publish onto the unrelated branch.
  expect(await start({ state, headSha: prHead })).toEqual({
    baseBranch: prHead,
    headSha: prHead,
    compareBaseRef: 'refs/remotes/origin/trunk'
  })
  // A number-only request takes the state and head from the host's own lookup.
  hostLookup.headSha = prHead
  expect(await start({ headRefName: '' })).toEqual({
    baseBranch: prHead,
    headSha: prHead,
    compareBaseRef: 'refs/remotes/origin/trunk'
  })
  expect(await start({ state })).toEqual(onBranch(unrelated))
  expect(await start({ headSha: prHead })).toEqual(onBranch(unrelated))
  expect(await start({ state: 'open', headSha: prHead })).toEqual(onBranch(unrelated))
  expect(await start({ state: 'closed', headSha: prHead })).toEqual(onBranch(unrelated))
})

it("never starts at another repository's PR of the same number", async () => {
  const { server, prHead, commit, setPullHead, reuseBranchName, start } =
    await serverWithPullRequest()
  setPullHead(commit("another repository's PR 42"))
  git(server, ['reset', '--quiet', '--hard', prHead])
  const seen = { state: 'merged', headSha: prHead }

  expect(await start(seen)).toEqual(onBranch(prHead))
  const unrelated = reuseBranchName()
  expect(await start(seen)).toEqual(onBranch(unrelated))
})

it('follows the branch when the PR head cannot be fetched, even with an earlier copy', async () => {
  const { prHead, reuseBranchName, start } = await serverWithPullRequest()
  const unrelated = reuseBranchName()
  const seen = { state: 'merged', headSha: prHead }
  expect(await start(seen)).toMatchObject({ baseBranch: prHead })

  expect(await start(seen, true)).toEqual(onBranch(unrelated))
})

it('follows a branch that continued after its PR was merged', async () => {
  const { prHead, commit, start } = await serverWithPullRequest()
  const continued = commit('next release')

  expect(await start({ state: 'merged', headSha: prHead })).toEqual(onBranch(continued))
})

it('follows the branch when a shallow clone cannot tell whether it contains the PR head', async () => {
  const { server, clone, prHead, commit, start } = await serverWithPullRequest()
  const continued = commit('next release')
  git(clone, ['fetch', '--quiet', '--depth=1', `file://${server}`, 'feature'])

  expect(await start({ state: 'merged', headSha: prHead })).toEqual(onBranch(continued))
})
