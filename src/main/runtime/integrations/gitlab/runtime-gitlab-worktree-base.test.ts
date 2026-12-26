import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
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
  const remoteDir = join(rootDir, 'origin.git')
  const workDir = join(rootDir, 'work')
  await git(rootDir, 'init', '--quiet', '--bare', remoteDir)
  await git(rootDir, 'clone', '--quiet', remoteDir, workDir)
  await git(workDir, 'checkout', '--quiet', '-b', 'main')
  await git(workDir, 'commit', '--quiet', '--allow-empty', '-m', 'init')
  await git(workDir, 'checkout', '--quiet', '-b', 'TASK-123')
  await git(workDir, 'commit', '--quiet', '--allow-empty', '-m', 'mr tip')
  await git(workDir, 'push', '--quiet', 'origin', 'main', 'TASK-123')
  const mrHeadSha = await git(workDir, 'rev-parse', 'HEAD')
  await git(remoteDir, 'update-ref', 'refs/merge-requests/42/head', mrHeadSha)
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
})
