import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import * as compareBaseRefFetch from '../../../git/remotes/compare-base-ref-fetch'
import * as gitlabKnownHostProbe from '../../../gitlab/projects/gitlab-known-host-probe'
import * as gitlabProjectRefResolution from '../../../gitlab/projects/gitlab-project-ref-resolution'
import { isAllowedPushTargetRemoteConflict } from '../../../workspaces/creation/selected-review-branch'
import { deriveExpectedGitLabProjectRef } from '../../../../shared/gitlab/gitlab-project-ref-provenance'
import { WorktreeResolveMrBase } from '../../../../shared/rpc-contract/workspaces/worktree-params'
import { resolveCreateBranchName } from '../../../workspaces/creation/worktree-create-branch'
import { resolveRuntimeGitLabWorktreeBase } from './runtime-gitlab-worktree-base'

const tempDirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

async function createRepoFixture(): Promise<{ repo: Repo; remoteDir: string; mrHeadSha: string }> {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-gitlab-mr-base-'))
  tempDirs.push(rootDir)
  const remoteDir = path.join(rootDir, 'origin.git')
  const workDir = path.join(rootDir, 'work')

  await gitExecFileAsync(['init', '--bare', remoteDir], { cwd: rootDir })
  await gitExecFileAsync(['clone', remoteDir, workDir], { cwd: rootDir })
  await gitExecFileAsync(['checkout', '-b', 'main'], { cwd: workDir })
  await gitExecFileAsync(
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'init'
    ],
    { cwd: workDir }
  )
  await gitExecFileAsync(['push', '-u', 'origin', 'main'], { cwd: workDir })
  await gitExecFileAsync(['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: remoteDir })

  await gitExecFileAsync(['checkout', '-b', 'TASK-123'], { cwd: workDir })
  await gitExecFileAsync(
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '-m',
      'mr tip'
    ],
    { cwd: workDir }
  )
  const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: workDir })
  const mrHeadSha = stdout.trim()
  await gitExecFileAsync(['push', 'origin', 'TASK-123'], { cwd: workDir })
  await gitExecFileAsync(['checkout', 'main'], { cwd: workDir })
  await gitExecFileAsync(['branch', '-D', 'TASK-123'], { cwd: workDir })

  const repo: Repo = {
    id: 'repo-1',
    path: workDir,
    displayName: 'repo-1',
    badgeColor: '#000000',
    addedAt: 0
  }
  return { repo, remoteDir, mrHeadSha }
}

describe('resolveRuntimeGitLabWorktreeBase', () => {
  it('returns branchNameOverride for a same-project MR and keeps its branch name on recreation', async () => {
    const { repo, mrHeadSha } = await createRepoFixture()
    const result = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )

    expect(result).toEqual({
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
      branchNameOverride: 'TASK-123'
    })
    if ('error' in result) {
      throw new Error(result.error)
    }

    const { stdout: resolvedTip } = await gitExecFileAsync(['rev-parse', result.baseBranch], {
      cwd: repo.path
    })
    expect(resolvedTip.trim()).toBe(mrHeadSha)

    const branchName = await resolveCreateBranchName(
      repo.path,
      result.branchNameOverride,
      'mr-42',
      { branchPrefix: 'custom', branchPrefixCustom: 'dev' },
      null
    )
    expect(branchName).toBe('TASK-123')
    expect(
      isAllowedPushTargetRemoteConflict('remote', branchName, {
        linkedGitLabMR: 42,
        branchNameOverride: result.branchNameOverride,
        pushTarget: result.pushTarget
      })
    ).toBe(true)
    expect(
      isAllowedPushTargetRemoteConflict('remote', branchName, {
        linkedGitLabMR: 42,
        pushTarget: result.pushTarget
      })
    ).toBe(false)
  })

  it('preserves branchNameOverride for fork MRs and missing remote branch fallback', async () => {
    const { repo, remoteDir, mrHeadSha } = await createRepoFixture()
    await gitExecFileAsync(['update-ref', 'refs/merge-requests/42/head', mrHeadSha], {
      cwd: remoteDir
    })
    await gitExecFileAsync(['update-ref', '-d', 'refs/heads/TASK-123'], { cwd: remoteDir })

    const forkResult = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: true
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(forkResult).toEqual({
      baseBranch: mrHeadSha,
      compareBaseRef: 'refs/remotes/origin/main',
      branchNameOverride: 'TASK-123'
    })

    const fallbackResult = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(fallbackResult).toEqual({
      baseBranch: mrHeadSha,
      compareBaseRef: 'refs/remotes/origin/main',
      branchNameOverride: 'TASK-123'
    })
  })

  it('verifies expectedProjectRef case-insensitively and rejects mismatched repos before fetching', async () => {
    const { repo } = await createRepoFixture()
    vi.spyOn(gitlabKnownHostProbe, 'getGlabKnownHosts').mockResolvedValue(['gitlab.example'])
    vi.spyOn(gitlabProjectRefResolution, 'getProjectRefForRemote').mockImplementation(
      async (_repoPath, remote) =>
        remote === 'origin'
          ? { host: 'gitlab.example', path: 'Team/App', subfolder: 'GitLab' }
          : null
    )
    const fetchSpy = vi.spyOn(compareBaseRefFetch, 'fetchReviewHead')

    const mismatch = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'gitlab.example', path: 'other/repo', subfolder: 'gitlab' }
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(mismatch).toEqual({
      error: 'Selected GitLab MR belongs to a different GitLab project.',
      errorCode: 'gitlab.projectMismatch'
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const matched = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'GITLAB.EXAMPLE', path: '/team/app/', subfolder: '/gitlab/' }
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(matched).toEqual({
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
      branchNameOverride: 'TASK-123'
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('matches canonical HTTPS and SSH project refs across mounted subfolders and rejects different subfolders', async () => {
    const { repo } = await createRepoFixture()
    vi.spyOn(gitlabKnownHostProbe, 'getGlabKnownHosts').mockResolvedValue(['code.example.com'])
    vi.spyOn(gitlabKnownHostProbe, 'getGlabHostSubfolder').mockImplementation((host) =>
      host.trim().toLowerCase() === 'code.example.com' ? 'gitlab' : undefined
    )
    vi.spyOn(gitlabProjectRefResolution, 'getProjectRefForRemote').mockImplementation(
      async (_repoPath, remote) =>
        remote === 'origin' ? { host: 'code.example.com', path: 'group/repo' } : null
    )
    const fetchSpy = vi.spyOn(compareBaseRefFetch, 'fetchReviewHead')

    const subfolderMismatch = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'code.example.com', path: 'group/repo', subfolder: 'other' }
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(subfolderMismatch).toEqual({
      error: 'Selected GitLab MR belongs to a different GitLab project.',
      errorCode: 'gitlab.projectMismatch'
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const pathMismatch = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'code.example.com', path: 'other/repo', subfolder: 'gitlab' }
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(pathMismatch).toEqual({
      error: 'Selected GitLab MR belongs to a different GitLab project.',
      errorCode: 'gitlab.projectMismatch'
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    const matched = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'code.example.com', path: 'group/repo', subfolder: 'gitlab' }
      },
      {
        store: {},
        resolveRepo: async () => repo
      }
    )
    expect(matched).toEqual({
      baseBranch: 'origin/TASK-123',
      compareBaseRef: 'refs/remotes/origin/main',
      pushTarget: { remoteName: 'origin', branchName: 'TASK-123' },
      branchNameOverride: 'TASK-123'
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('distinguishes known web root subfolder="" from mounted subfolder across HTTP and SSH', async () => {
    const { repo } = await createRepoFixture()
    vi.spyOn(gitlabKnownHostProbe, 'getGlabKnownHosts').mockResolvedValue(['code.example.com'])
    vi.spyOn(gitlabKnownHostProbe, 'getGlabHostSubfolder').mockImplementation((host) =>
      host.trim().toLowerCase() === 'code.example.com' ? 'gitlab' : undefined
    )
    const fetchSpy = vi.spyOn(compareBaseRefFetch, 'fetchReviewHead')

    expect(
      deriveExpectedGitLabProjectRef({
        projectRef: { host: 'code.example.com', path: 'group/repo' },
        url: 'https://code.example.com/group/repo/-/merge_requests/42'
      })
    ).toEqual({ host: 'code.example.com', path: 'group/repo', subfolder: '' })
    expect(
      deriveExpectedGitLabProjectRef({
        projectRef: { host: 'code.example.com', path: 'group/repo' },
        url: 'https://code.example.com/gitlab/group/repo/-/merge_requests/42'
      })
    ).toEqual({ host: 'code.example.com', path: 'group/repo', subfolder: 'gitlab' })
    expect(
      WorktreeResolveMrBase.parse({
        repo: `id:${repo.id}`,
        mrIid: 42,
        expectedProjectRef: { host: 'code.example.com', path: 'group/repo', subfolder: '' }
      }).expectedProjectRef
    ).toEqual({ host: 'code.example.com', path: 'group/repo', subfolder: '' })

    vi.spyOn(gitlabProjectRefResolution, 'getProjectRefForRemote').mockImplementation(
      async (_repoPath, remote) =>
        remote === 'origin' ? { host: 'code.example.com', path: 'group/repo' } : null
    )
    const rootExpectedVsMountedSsh = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'code.example.com', path: 'group/repo', subfolder: '' }
      },
      { store: {}, resolveRepo: async () => repo }
    )
    expect(rootExpectedVsMountedSsh).toEqual({
      error: 'Selected GitLab MR belongs to a different GitLab project.',
      errorCode: 'gitlab.projectMismatch'
    })
    expect(fetchSpy).not.toHaveBeenCalled()

    await gitExecFileAsync(
      ['remote', 'set-url', 'origin', 'https://code.example.com/group/repo.git'],
      { cwd: repo.path }
    )
    const mountedExpectedVsRootHttp = await resolveRuntimeGitLabWorktreeBase(
      {
        repoSelector: `id:${repo.id}`,
        mrIid: 42,
        sourceBranch: 'TASK-123',
        targetBranch: 'main',
        isCrossRepository: false,
        expectedProjectRef: { host: 'code.example.com', path: 'group/repo', subfolder: 'gitlab' }
      },
      { store: {}, resolveRepo: async () => repo }
    )
    expect(mountedExpectedVsRootHttp).toEqual({
      error: 'Selected GitLab MR belongs to a different GitLab project.',
      errorCode: 'gitlab.projectMismatch'
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
