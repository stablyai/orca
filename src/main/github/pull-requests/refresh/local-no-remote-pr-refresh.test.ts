import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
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
import { ghRepoExecOptions, githubRepoContext } from '../../repositories/github-repository-identity'
import { resolvePRForBranchOutcome } from '../../client/lookup/branch-lookup-resolution'
import { prRefreshRateLimitPausedUntil } from './pr-refresh-rate-limit-gate'
import {
  clearVisiblePRRefreshWindow,
  reportVisiblePRRefreshCandidates
} from './pr-refresh-coordinator'
import { setPRRefreshRendererPort } from './pr-refresh-renderer-port'
import {
  handleLocalWatchEvents,
  handleWatchOverflow,
  type ActiveWatch
} from '../../../ipc/worktrees/creation/worktree-base-directory-watch-events'
import { EMPTY_HEAD_IDENTITY_SCOPE } from '../../../ipc/worktrees/creation/worktree-head-identity-scope'
import { createWorktreeHeadIdentityRefreshState } from '../../../ipc/worktrees/creation/worktree-head-identity-refresh'
import { WorktreeWatcherFailureRefreshCooldown } from '../../../ipc/worktrees/creation/worktree-watcher-failure-refresh-cooldown'
import { startGitCommonPrimaryPolling } from '../../../ipc/worktrees/git/worktree-git-common-primary-polling'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  hostedReviewRepoScope,
  scopeGeneration
} from '../../../source-control/hosted-review-scope-generations'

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

function makeCandidate(repoPath: string): GitHubPRRefreshCandidate {
  return {
    cacheKey: `local::${repoPath}::feature/test`,
    repoId: 'repo-1',
    repoPath,
    repoKind: 'git',
    worktreeId: `repo-1::${repoPath}`,
    branch: 'feature/test',
    isBare: false,
    isSelected: false
  }
}

function makeWatch(repoPath: string): ActiveWatch {
  const mainWindowStub = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: vi.fn()
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double for BrowserWindow only exercises isDestroyed() and webContents.send().
  const mainWindow = mainWindowStub as unknown as BrowserWindow
  return {
    key: `git-common:${join(repoPath, '.git')}`,
    kind: 'git-common',
    path: join(repoPath, '.git'),
    repos: new Map([
      [
        'repo-1',
        {
          repoId: 'repo-1',
          repoName: 'test-repo',
          repoPath,
          nestWorkspaces: false
        }
      ]
    ]),
    mainWindow,
    notifyTimer: null,
    pendingStructureRepoIds: new Set(),
    pendingGitStatusRepoIds: new Set(),
    pendingHeadIdentityRepoIds: new Set(),
    pendingHeadMoveRepoIds: new Set(),
    pendingHeadIdentityScope: EMPTY_HEAD_IDENTITY_SCOPE,
    pendingGitStatusScope: EMPTY_HEAD_IDENTITY_SCOPE,
    headIdentityRefresh: createWorktreeHeadIdentityRefreshState(),
    isRuntimeEnvironmentActive: () => false,
    disposed: false,
    subscription: { unsubscribe: async () => {} },
    gitStatusRefPaths: new Set(),
    watcherFailureRefresh: new WorktreeWatcherFailureRefreshCooldown()
  }
}

describe('local zero-remote PR refresh gating and watcher-driven invalidation', () => {
  const tempDirs: string[] = []
  const savedGhRepo = process.env.GH_REPO

  beforeEach(() => {
    delete process.env.GH_REPO
    ghExecFileAsyncMock.mockReset()
    _resetRateLimitCache()
    _resetRemoteNameListingCache()
    _resetOriginGitHubApiRepositoryCache()
    setPRRefreshRendererPort({
      isRendererOpen: () => true,
      sendToTrustedUI: () => {}
    })
  })

  afterEach(() => {
    if (savedGhRepo === undefined) {
      delete process.env.GH_REPO
    } else {
      process.env.GH_REPO = savedGhRepo
    }
    clearVisiblePRRefreshWindow(901)
    clearVisiblePRRefreshWindow(902)
    clearVisiblePRRefreshWindow(903)
    setPRRefreshRendererPort(null)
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

  it('refreshes within debounce when a watched .git/config change adds a GitHub remote', async () => {
    const repoPath = createTempLocalGitRepo()
    tempDirs.push(repoPath)
    const candidate = makeCandidate(repoPath)
    const scope = hostedReviewRepoScope(repoPath, LOCAL_EXECUTION_HOST_ID)
    const genBefore = scopeGeneration(scope)

    // Initial lookup with zero remotes spawns no gh subprocess.
    reportVisiblePRRefreshCandidates([candidate], 1, 901)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(ghExecFileAsyncMock).not.toHaveBeenCalled()

    // Now add a GitHub remote and deliver the watched .git/config event.
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/octocat/hello-world.git'], {
      cwd: repoPath,
      stdio: 'ignore'
    })
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'api' && args[1] === 'rate_limit') {
        return {
          stdout: JSON.stringify({
            resources: {
              core: { limit: 5000, remaining: 4999, reset: Math.floor(Date.now() / 1000) + 3600 },
              search: { limit: 30, remaining: 30, reset: Math.floor(Date.now() / 1000) + 60 },
              graphql: { limit: 5000, remaining: 4999, reset: Math.floor(Date.now() / 1000) + 3600 }
            }
          }),
          stderr: ''
        }
      }
      return { stdout: '[]', stderr: '' }
    })

    const watch = makeWatch(repoPath)
    handleLocalWatchEvents(
      watch,
      null,
      [{ type: 'update', path: join(repoPath, '.git', 'config') }],
      () => [watch]
    )

    // Within the 250ms debounce + async drain, scope generation bumps and gh is invoked for the new remote.
    await vi.waitFor(
      () => {
        expect(scopeGeneration(scope)).toBeGreaterThan(genBefore)
        expect(ghExecFileAsyncMock).toHaveBeenCalled()
      },
      { timeout: 2_000 }
    )
  })

  it('recovers from missed watcher events (overflow and atomic .git/config rename via bounded fallback poll)', async () => {
    const repoPath = createTempLocalGitRepo()
    tempDirs.push(repoPath)
    const candidate = makeCandidate(repoPath)
    const scope = hostedReviewRepoScope(repoPath, LOCAL_EXECUTION_HOST_ID)

    // 1. Overflow path: missed events trigger handleWatchOverflow -> debounced config invalidation.
    const genBeforeOverflow = scopeGeneration(scope)
    reportVisiblePRRefreshCandidates([candidate], 1, 902)
    await new Promise((resolve) => setTimeout(resolve, 60))
    const watch = makeWatch(repoPath)
    handleWatchOverflow(watch, () => [watch])
    await vi.waitFor(
      () => {
        expect(scopeGeneration(scope)).toBeGreaterThan(genBeforeOverflow)
      },
      { timeout: 2_000 }
    )

    // 2. Atomic rename missed by native watcher: bounded primary fallback poll catches it.
    const detected: string[] = []
    const poller = await startGitCommonPrimaryPolling(
      join(repoPath, '.git'),
      () => [],
      (events) => {
        for (const event of events) {
          detected.push(event.path)
        }
        handleLocalWatchEvents(watch, null, events, () => [watch])
      },
      25,
      {
        isWindowVisible: () => true,
        onWindowHidden: () => () => {},
        onWindowBecameVisible: () => () => {}
      }
    )
    try {
      const genBeforeRename = scopeGeneration(scope)
      const configPath = join(repoPath, '.git', 'config')
      const stagedPath = join(repoPath, '.git', 'config.staged')
      writeFileSync(
        stagedPath,
        '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/octocat/hello-world.git\n'
      )
      renameSync(stagedPath, configPath)

      await vi.waitFor(
        () => {
          expect(detected).toContain(configPath)
          expect(scopeGeneration(scope)).toBeGreaterThan(genBeforeRename)
        },
        { timeout: 2_000 }
      )
    } finally {
      await poller.unsubscribe()
    }
  })
})
