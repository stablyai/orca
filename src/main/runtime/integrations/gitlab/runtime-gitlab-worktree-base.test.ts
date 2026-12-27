import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import {
  gitlabMergeRequestHeadLocalRef,
  reviewHeadRemoteRefComponent
} from '#shared/worktree/hosted-review/review-head-tracking-ref'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { resolveRuntimeGitLabWorktreeBase } from './runtime-gitlab-worktree-base'

const tempDirs: string[] = []

afterEach(async () => {
  await removeTempDirs(tempDirs.splice(0))
})

async function git(cwd: string, ...argv: string[]): Promise<string> {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  return (await gitExecFileAsync([...identity, ...argv], { cwd })).stdout.trim()
}

/** A clone whose MR !42 source branch is gone from the remote, with its tracking ref left behind. */
async function createDeletedSourceBranchFixture(): Promise<{ repo: Repo; mrHeadSha: string }> {
  const rootDir = await mkdtemp(join(tmpdir(), 'orca-gitlab-mr-base-'))
  tempDirs.push(rootDir)
  const remoteDir = join(rootDir, 'origin')
  const workDir = join(rootDir, 'work')
  await git(rootDir, 'init', '--quiet', remoteDir)
  await git(remoteDir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(remoteDir, 'commit', '--quiet', '--allow-empty', '-m', 'init')
  await git(remoteDir, 'switch', '--quiet', '-c', 'TASK-123')
  await git(remoteDir, 'commit', '--quiet', '--allow-empty', '-m', 'mr tip')
  const mrHeadSha = await git(remoteDir, 'rev-parse', 'HEAD')
  await git(remoteDir, 'update-ref', 'refs/merge-requests/42/head', mrHeadSha)
  await git(remoteDir, 'switch', '--quiet', 'main')
  await git(rootDir, 'clone', '--quiet', remoteDir, workDir)
  await git(remoteDir, 'update-ref', '-d', 'refs/heads/TASK-123')
  const repo = { id: 'repo-1', path: workDir, displayName: 'repo-1', badgeColor: '', addedAt: 0 }
  return { repo, mrHeadSha }
}

describe('resolveRuntimeGitLabWorktreeBase', () => {
  it('starts from the MR head and keeps its branch name when the remote has no source branch', async () => {
    const { repo, mrHeadSha } = await createDeletedSourceBranchFixture()
    const resolve = (isCrossRepository: boolean) =>
      resolveRuntimeGitLabWorktreeBase(
        {
          repoSelector: `id:${repo.id}`,
          mrIid: 42,
          sourceBranch: 'TASK-123',
          targetBranch: 'main',
          isCrossRepository
        },
        { store: {}, resolveRepo: async () => repo }
      )

    expect(await resolve(true)).toEqual({
      baseBranch: mrHeadSha,
      compareBaseRef: 'refs/remotes/origin/main',
      branchNameOverride: 'TASK-123'
    })
    // Without the push target, the stale origin/TASK-123 ref renames the workspace branch to TASK-123-2.
    expect(await resolve(false)).toEqual({
      baseBranch: mrHeadSha,
      compareBaseRef: 'refs/remotes/origin/main',
      branchNameOverride: 'TASK-123',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' }
    })
  })

  it('starts from the saved fork MR commit when Git cannot resolve the proxy', async ({
    onTestFinished
  }) => {
    for (const name of ['NO_PROXY', 'no_proxy']) {
      const previous = process.env[name]
      delete process.env[name]
      if (previous !== undefined) {
        onTestFinished(() => {
          process.env[name] = previous
        })
      }
    }
    const { repo, mrHeadSha } = await createDeletedSourceBranchFixture()
    const remoteUrl = 'https://gitlab.example.invalid/acme/project.git'
    const savedHead = gitlabMergeRequestHeadLocalRef(
      reviewHeadRemoteRefComponent('origin', remoteUrl),
      42
    )
    await git(repo.path, 'update-ref', savedHead, mrHeadSha)
    await git(repo.path, 'remote', 'set-url', 'origin', remoteUrl)
    // An empty DNS label between two dots makes resolution fail without a live proxy.
    await git(repo.path, 'config', 'remote.origin.proxy', 'http://proxy..invalid:9')
    await expect(git(repo.path, 'ls-remote', 'origin')).rejects.toThrow(
      'Could not resolve proxy: proxy..invalid'
    )

    const result = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: true
      },
      { store: {}, resolveRepo: async () => repo }
    )

    expect(result).toMatchObject({ baseBranch: mrHeadSha })
  })
})
