import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import type * as GhExecFileModule from '../../../git/command-runner/hosted-cli/gh-exec-file'

const ghExecFileAsyncMock = vi.hoisted(() => vi.fn())

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GhExecFileModule>()
  return {
    ...actual,
    ghExecFileAsync: ghExecFileAsyncMock
  }
})

import { _resetRateLimitCache } from '../../api/rate-limit'
import { _resetRemoteNameListingCache } from '../../../git/remotes/remote-name-listing'
import { _resetOriginGitHubApiRepositoryCache } from '../../repositories/github-api-repository-remote-probe'
import {
  _resetOwnerRepoCache,
  ghRepoExecOptions,
  githubRepoContext
} from '../../repositories/github-repository-identity'
import { resolvePRForBranchOutcome } from '../../client/lookup/branch-lookup-resolution'
import { prRefreshRateLimitPausedUntil } from './pr-refresh-rate-limit-gate'
import { startGitCommonPrimaryPolling } from '../../../ipc/worktrees/git/worktree-git-common-primary-polling'

const FIXED_RESET_EPOCH_S = 1_900_000_000

function createTempLocalGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-no-remote-pr-'))
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })
  writeFileSync(join(dir, 'README.md'), 'hello\n')
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return dir
}

function makeCandidate(repoPath: string, branch = 'feature/test'): GitHubPRRefreshCandidate {
  return {
    cacheKey: `local::${repoPath}::${branch}`,
    repoId: 'repo-1',
    repoPath,
    repoKind: 'git',
    worktreeId: `repo-1::${repoPath}::${branch}`,
    branch,
    isBare: false,
    isSelected: false
  }
}

function mockGhHealthyEmpty(): void {
  ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
    if (args[0] === 'api' && args[1] === 'rate_limit') {
      return {
        stdout: JSON.stringify({
          resources: {
            core: { limit: 5000, remaining: 4999, reset: FIXED_RESET_EPOCH_S },
            search: { limit: 30, remaining: 30, reset: FIXED_RESET_EPOCH_S },
            graphql: { limit: 5000, remaining: 4999, reset: FIXED_RESET_EPOCH_S }
          }
        }),
        stderr: ''
      }
    }
    if (args.includes('--include')) {
      return { stdout: 'HTTP/1.1 200 OK\r\n\r\n[]', stderr: '' }
    }
    return { stdout: '[]', stderr: '' }
  })
}

describe('local zero-remote PR refresh short-circuit', () => {
  const tempDirs: string[] = []
  const savedGhRepo = process.env.GH_REPO

  beforeEach(() => {
    delete process.env.GH_REPO
    ghExecFileAsyncMock.mockReset()
    _resetRateLimitCache()
    _resetRemoteNameListingCache()
    _resetOriginGitHubApiRepositoryCache()
    _resetOwnerRepoCache()
  })

  afterEach(() => {
    if (savedGhRepo === undefined) {
      delete process.env.GH_REPO
    } else {
      process.env.GH_REPO = savedGhRepo
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('skips gh rate_limit and gh pr view when a local repo has zero git remotes', async () => {
    const repoPath = createTempLocalGitRepo()
    tempDirs.push(repoPath)
    const candidate = makeCandidate(repoPath)

    const pausedUntil = await prRefreshRateLimitPausedUntil(candidate, true)
    expect(pausedUntil).toBeNull()

    const outcome = await resolvePRForBranchOutcome({
      repoPath,
      branchName: 'feature/test',
      connectionId: null,
      options: {},
      localGitOptions: {},
      ghOptions: ghRepoExecOptions(githubRepoContext(repoPath, null, {})),
      executionScope: 'test-scope'
    })
    expect(outcome.kind).toBe('no-pr')
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()
  })

  it('clears the zero-remote short-circuit via readLocalGitConfigSignature when a remote is added', async () => {
    const repoPath = createTempLocalGitRepo()
    tempDirs.push(repoPath)
    const candidate = makeCandidate(repoPath)
    mockGhHealthyEmpty()

    // Populate the signed zero-remote cache: zero gh calls.
    expect(await prRefreshRateLimitPausedUntil(candidate, true)).toBeNull()
    const beforeOutcome = await resolvePRForBranchOutcome({
      repoPath,
      branchName: 'feature/test',
      connectionId: null,
      options: {},
      localGitOptions: {},
      ghOptions: ghRepoExecOptions(githubRepoContext(repoPath, null, {})),
      executionScope: 'test-scope'
    })
    expect(beforeOutcome.kind).toBe('no-pr')
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()

    // Adding a remote rewrites .git/config; readLocalGitConfigSignature invalidates the cached
    // empty remote listing and owner-repo negative cache without waiting for any TTL.
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/octocat/hello-world.git'], {
      cwd: repoPath,
      stdio: 'ignore'
    })

    expect(await prRefreshRateLimitPausedUntil(candidate, true)).toBeNull()
    expect(
      ghExecFileAsyncMock.mock.calls.some(
        ([args]) => Array.isArray(args) && args[0] === 'api' && args[1] === 'rate_limit'
      )
    ).toBe(true)

    await resolvePRForBranchOutcome({
      repoPath,
      branchName: 'feature/test',
      connectionId: null,
      options: {},
      localGitOptions: {},
      ghOptions: ghRepoExecOptions(githubRepoContext(repoPath, null, {})),
      executionScope: 'test-scope'
    })
    expect(
      ghExecFileAsyncMock.mock.calls.some(
        ([args]) =>
          Array.isArray(args) &&
          args[0] === 'api' &&
          typeof args[1] === 'string' &&
          args[1].includes('repos/octocat/hello-world/pulls')
      )
    ).toBe(true)
  })

  it('detects atomic .git/config rename via bounded fallback poll and resumes PR lookups', async () => {
    const repoPath = createTempLocalGitRepo()
    tempDirs.push(repoPath)
    const candidate = makeCandidate(repoPath)
    mockGhHealthyEmpty()

    expect(await prRefreshRateLimitPausedUntil(candidate, true)).toBeNull()
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()

    const detected: string[] = []
    const poller = await startGitCommonPrimaryPolling(
      join(repoPath, '.git'),
      () => [],
      (events) => {
        for (const event of events) {
          detected.push(event.path)
        }
      },
      25,
      {
        isWindowVisible: () => true,
        onWindowHidden: () => () => {},
        onWindowBecameVisible: () => () => {}
      }
    )
    try {
      const configPath = join(repoPath, '.git', 'config')
      const stagedPath = join(repoPath, '.git', 'config.staged')
      writeFileSync(
        stagedPath,
        '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/octocat/hello-world.git\n'
      )
      renameSync(stagedPath, configPath)

      await vi.waitFor(() => {
        expect(detected).toContain(configPath)
      })

      expect(await prRefreshRateLimitPausedUntil(candidate, true)).toBeNull()
      expect(ghExecFileAsyncMock).toHaveBeenCalled()
    } finally {
      await poller.unsubscribe()
    }
  })
})
