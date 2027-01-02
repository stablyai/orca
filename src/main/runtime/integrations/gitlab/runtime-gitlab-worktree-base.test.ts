import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { materializeWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-materialization'
import { resolveRuntimeGitLabWorktreeBase } from './runtime-gitlab-worktree-base'

const tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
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

  it.skipIf(process.platform === 'win32')(
    "sends a fork merge request's plain push to its fork when the main project is in a subgroup",
    async () => {
      const { repo } = await createDeletedSourceBranchFixture()
      const rootDir = join(repo.path, '..')
      const [main, fork] = [join(rootDir, 'acme/team/app.git'), join(rootDir, 'alice/app.git')]
      await git(rootDir, 'clone', '--quiet', '--mirror', 'origin.git', main)
      await git(rootDir, 'clone', '--quiet', '--bare', 'origin.git', fork)
      await git(repo.path, 'push', '--quiet', fork, 'TASK-123')
      await git(repo.path, 'remote', 'set-url', 'origin', 'git@gitlab.com:acme/team/app.git')
      const script = (name: string, body: string) =>
        writeFile(join(rootDir, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
      await mkdir(join(rootDir, 'bin'))
      await script('ssh', `cd '${rootDir}' && eval "$2"`)
      await script(
        'glab',
        `case "$*" in
  *'projects/acme%2Fteam%2Fapp/merge_requests/42') echo '{"source_project_id":7}';;
  *'projects/7') echo '{"id":7,"path_with_namespace":"alice/app"}';;
  *) exit 1;;
esac`
      )
      vi.stubEnv('GIT_SSH_COMMAND', `'${join(rootDir, 'bin', 'ssh')}'`)
      vi.stubEnv('GIT_SSH_VARIANT', 'simple')
      vi.stubEnv('PATH', [join(rootDir, 'bin'), process.env.PATH].join(delimiter))

      const mergeRequest = { sourceBranch: 'TASK-123', isCrossRepository: true }
      const start = await resolveRuntimeGitLabWorktreeBase(
        { repoSelector: `id:${repo.id}`, mrIid: 42, targetBranch: 'main', ...mergeRequest },
        { store: {}, resolveRepo: async () => repo }
      )
      const pushTarget = {
        remoteName: 'pr-alice-app',
        branchName: 'TASK-123',
        remoteUrl: 'git@gitlab.com:alice/app.git'
      }
      expect(start).toMatchObject({ pushTarget })

      await materializeWorktreePushTargetRemote(repo.path, pushTarget)
      await git(repo.path, 'commit', '--quiet', '--allow-empty', '-m', 'agent work')
      await git(repo.path, 'push', '--quiet')
      const head = await git(repo.path, 'rev-parse', 'HEAD')
      const branchesAtHead = (project: string) =>
        git(project, 'for-each-ref', '--points-at', head, '--format=%(refname)')
      expect(await branchesAtHead(fork)).toBe('refs/heads/TASK-123')
      expect(await branchesAtHead(main)).toBe('')
    }
  )
})
