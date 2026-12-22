// Perf contract (perf/worktree-remove-skip-sparse-and-dedupe-list, 3,253-worktree fleet traces):
// On POSIX, deleting a worktree in a repo with `extensions.worktreeConfig = true` without an archive
// hook must list worktrees once (Windows runs an extra post-remove verification), must never run
// per-worktree sparse-checkout probes, and must keep unrelated siblings' sparse cache warm through
// both the publish notification and the git-common watcher's deletion echo while still invalidating
// on `config.worktree` changes.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import type * as GitExecFile from '../../../git/command-runner/git-exec-file'
import type * as WorktreeSparseState from '../../../git/worktrees/sparse-checkout/worktree-sparse-state'
import type * as WorkspaceHooks from '../../../workspace-hooks/hooks'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  clearSparseCheckoutStateCache,
  detectSparseCheckoutCached
} from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../../../workspaces/removal/worktree-background-removal'
import { EMPTY_HEAD_IDENTITY_SCOPE } from '../creation/worktree-head-identity-scope'
import { createWorktreeHeadIdentityRefreshState } from '../creation/worktree-head-identity-refresh'
import {
  handleLocalWatchEvents,
  type ActiveWatch
} from '../creation/worktree-base-directory-watch-events'
import { registerSparseCheckoutCacheInvalidation } from '../listing/register-sparse-checkout-cache-invalidation'
import { notifyWorktreesChanged } from '../worktree-change-notifications'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { deleteBranchAfterWorktreeRemoval } from '../../../git/worktrees/removal/worktree-branch-removal'
import { runSerializedWorktreeRemovalAcceptance } from '../../../workspaces/removal/worktree-removal-acceptance-queue'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

const { counts, hookState } = vi.hoisted(() => {
  const state: {
    archiveScript: string
    onRun: (() => Promise<void>) | undefined
  } = {
    archiveScript: '',
    onRun: undefined
  }
  return {
    counts: { worktreeList: 0, sparseProbe: 0 },
    hookState: state
  }
})

vi.mock('../../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsync: (...args: Parameters<typeof actual.gitExecFileAsync>) => {
      const gitArgs = args[0]
      const worktreeIndex = gitArgs.indexOf('worktree')
      if (worktreeIndex !== -1 && gitArgs[worktreeIndex + 1] === 'list') {
        counts.worktreeList += 1
      }
      return actual.gitExecFileAsync(...args)
    }
  }
})

vi.mock('../../../git/worktrees/sparse-checkout/worktree-sparse-state', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeSparseState>()
  return {
    ...actual,
    detectSparseCheckout: (...args: Parameters<typeof actual.detectSparseCheckout>) => {
      counts.sparseProbe += 1
      return actual.detectSparseCheckout(...args)
    }
  }
})

vi.mock('../../../workspace-hooks/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceHooks>()
  return {
    ...actual,
    getEffectiveHooksAsync: async () =>
      hookState.archiveScript ? { scripts: { archive: hookState.archiveScript } } : null,
    runHook: async (...args: Parameters<typeof WorkspaceHooks.runHook>) => {
      await args[5]?.verifyCheckout?.()
      await hookState.onRun?.()
      return { success: true, output: '', exitCode: 0 }
    }
  }
})

let scratchDir = ''
let repoPath = ''
let targetWorktree = ''
let siblingWorktree = ''
let disposeSparseInvalidation: (() => void) | undefined

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

function createMainWindow(): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: notifications read only isDestroyed and webContents.send.
  return {
    isDestroyed: () => false,
    webContents: { send: () => {} }
  } as unknown as BrowserWindow
}

function createContext(repo: Repo, mainWindow: BrowserWindow): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by executeWorktreeRemoval.
  return {
    mainWindow,
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getRepo: (id: string) => (id === repo.id ? repo : undefined),
      getSettings: () => ({}),
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
      closeFileWatchersForRemoval: async () => {},
      stopTerminalsForWorktree: async () => ({ stopped: 0 }),
      clearOptimisticReconcileToken: () => {},
      publishWorktreeRemovalChange: (repoId: string) => notifyWorktreesChanged(mainWindow, repoId),
      releaseRemovedWorktreeHostSessions: () => {}
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeIpcContext
}

function createGitCommonWatch(repo: Repo, mainWindow: BrowserWindow): ActiveWatch {
  const gitCommonPath = join(repo.path, '.git')
  return {
    key: `git-common:local:${gitCommonPath}`,
    kind: 'git-common',
    path: gitCommonPath,
    repos: new Map([[repo.id, { repoId: repo.id, repoName: 'repo', nestWorkspaces: false }]]),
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handleLocalWatchEvents does not invoke subscription methods on non-error events.
    subscription: undefined as never,
    gitStatusRefPaths: new Set(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: error cooldown is unused on non-error events.
    watcherFailureRefresh: undefined as never
  }
}

beforeEach(async () => {
  counts.worktreeList = 0
  counts.sparseProbe = 0
  hookState.archiveScript = ''
  hookState.onRun = undefined
  clearSparseCheckoutStateCache()

  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-wt-remove-bounds-')))
  repoPath = join(scratchDir, 'repo')
  targetWorktree = join(scratchDir, 'target')
  siblingWorktree = join(scratchDir, 'sibling')
  const recordsDir = join(scratchDir, 'records')

  await mkdir(repoPath, { recursive: true })
  await mkdir(recordsDir, { recursive: true })
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  // Force per-worktree sparse detection if any caller mistakenly calls annotateSparseCheckoutStatus.
  await git(['config', 'core.repositoryformatversion', '1'], repoPath)
  await git(['config', 'extensions.worktreeConfig', 'true'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  await git(['worktree', 'add', '-q', targetWorktree, '-b', 'target'], repoPath)
  await git(['worktree', 'add', '-q', siblingWorktree, '-b', 'sibling'], repoPath)
  await loadWorktreeRemovalRecords(recordsDir)
})

afterEach(async () => {
  vi.useRealTimers()
  disposeSparseInvalidation?.()
  disposeSparseInvalidation = undefined
  clearSparseCheckoutStateCache()
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')('worktree removal listing bounds', () => {
  it('lists once without sparse probes and keeps sibling sparse cache warm across publish and watcher echo', async () => {
    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0
    }
    const mainWindow = createMainWindow()
    const context = createContext(repo, mainWindow)
    disposeSparseInvalidation = registerSparseCheckoutCacheInvalidation(mainWindow, context.store)

    // Warm the sparse cache for both worktrees before deleting one.
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    await detectSparseCheckoutCached(repoPath, targetWorktree)
    counts.worktreeList = 0
    counts.sparseProbe = 0

    const worktreeId = `${repo.id}::${targetWorktree}`
    const accepted = await executeWorktreeRemoval(
      context,
      { worktreeId },
      repo,
      repo.id,
      targetWorktree,
      'local'
    )
    await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

    expect(counts.worktreeList).toBe(1)
    expect(counts.sparseProbe).toBe(0)

    // Simulate a late git-common watcher echo of the removal arriving after publish, including the
    // deleted worktree's `config.worktree` unlink and the `worktrees/` dir mtime update, then flush.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const watch = createGitCommonWatch(repo, mainWindow)
    const deletedAdminDir = join(repoPath, '.git', 'worktrees', 'target')
    handleLocalWatchEvents(
      watch,
      null,
      [
        { type: 'delete', path: join(deletedAdminDir, 'HEAD') },
        { type: 'delete', path: join(deletedAdminDir, 'gitdir') },
        { type: 'delete', path: join(deletedAdminDir, 'config.worktree') },
        { type: 'delete', path: deletedAdminDir },
        { type: 'update', path: join(repoPath, '.git', 'worktrees') }
      ],
      () => [watch]
    )
    await vi.advanceTimersByTimeAsync(300)

    // Sibling stays warm in cache while the deleted worktree's own entry was invalidated.
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    expect(counts.sparseProbe).toBe(0)
    await detectSparseCheckoutCached(repoPath, targetWorktree)
    expect(counts.sparseProbe).toBe(1)

    // A real `config.worktree` update must still invalidate the repo's sparse cache.
    handleLocalWatchEvents(
      watch,
      null,
      [{ type: 'update', path: join(repoPath, '.git', 'worktrees', 'sibling', 'config.worktree') }],
      () => [watch]
    )
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    expect(counts.sparseProbe).toBe(2)

    // A standalone `config.worktree` deletion (without admin-dir removal) must also invalidate.
    handleLocalWatchEvents(
      watch,
      null,
      [{ type: 'delete', path: join(repoPath, '.git', 'worktrees', 'sibling', 'config.worktree') }],
      () => [watch]
    )
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    expect(counts.sparseProbe).toBe(3)

    // A shared `.git/config` update must also invalidate the repo's sparse cache.
    handleLocalWatchEvents(
      watch,
      null,
      [{ type: 'update', path: join(repoPath, '.git', 'config') }],
      () => [watch]
    )
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    expect(counts.sparseProbe).toBe(4)

    // External admin-entry creation (e.g. replacing a removed sparse checkout at the same path) must invalidate.
    handleLocalWatchEvents(
      watch,
      null,
      [{ type: 'create', path: join(repoPath, '.git', 'worktrees', 'replaced') }],
      () => [watch]
    )
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    expect(counts.sparseProbe).toBe(5)

    // Updating a linked worktree's `info/sparse-checkout` must also invalidate.
    handleLocalWatchEvents(
      watch,
      null,
      [
        {
          type: 'update',
          path: join(repoPath, '.git', 'worktrees', 'sibling', 'info', 'sparse-checkout')
        }
      ],
      () => [watch]
    )
    await detectSparseCheckoutCached(repoPath, siblingWorktree)
    expect(counts.sparseProbe).toBe(6)
  })

  it('re-lists before and after an archive hook runs without probing sparse-checkout state', async () => {
    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0
    }
    const context = createContext(repo, createMainWindow())
    hookState.archiveScript = 'echo archive'
    hookState.onRun = async () => {
      await git(['worktree', 'lock', '--reason', 'hook-locked', targetWorktree], repoPath)
    }

    const worktreeId = `${repo.id}::${targetWorktree}`
    await expect(
      executeWorktreeRemoval(context, { worktreeId }, repo, repo.id, targetWorktree, 'local')
    ).rejects.toThrow(/locked/i)

    expect(counts.worktreeList).toBe(3)
    expect(counts.sparseProbe).toBe(0)
  })

  it('refuses forced removal when an archive hook moves a sibling worktree inside the target', async () => {
    const repo: Repo = {
      id: 'repo-1',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0
    }
    const context = createContext(repo, createMainWindow())
    const nestedChild = join(targetWorktree, 'child')
    const uncommittedFile = join(nestedChild, 'uncommitted.txt')
    hookState.archiveScript = 'echo archive'
    hookState.onRun = async () => {
      await git(['worktree', 'move', siblingWorktree, nestedChild], repoPath)
      await writeFile(uncommittedFile, 'unsaved data\n')
    }

    const worktreeId = `${repo.id}::${targetWorktree}`
    await expect(
      executeWorktreeRemoval(
        context,
        { worktreeId, force: true },
        repo,
        repo.id,
        targetWorktree,
        'local'
      )
    ).rejects.toThrow(/contains another registered worktree/i)

    expect(counts.worktreeList).toBe(3)
    expect(counts.sparseProbe).toBe(0)
    expect(existsSync(uncommittedFile)).toBe(true)
  })

  it('records the live branch tip when preserving an unmerged branch that advanced after listing', async () => {
    const staleHead = (await git(['rev-parse', 'refs/heads/target'], repoPath)).trim()
    await writeFile(join(targetWorktree, 'unmerged.txt'), 'new commit\n')
    await git(['add', '-A'], targetWorktree)
    await git(['commit', '-qm', 'unmerged'], targetWorktree)
    const liveHead = (await git(['rev-parse', 'refs/heads/target'], repoPath)).trim()
    expect(liveHead).not.toBe(staleHead)

    await git(['worktree', 'remove', '--force', targetWorktree], repoPath)
    const result = await deleteBranchAfterWorktreeRemoval(repoPath, 'target', staleHead, {})

    expect(result).toEqual({
      branchDeleted: false,
      branchDeleteOutcome: 'preserved',
      preservedBranch: { branchName: 'target', head: liveHead }
    })
  })

  it('reports whether a same-repo removal waited in the acceptance queue', async () => {
    let releaseFirst!: () => void
    const firstEntered = new Promise<void>((resolve) => {
      void runSerializedWorktreeRemovalAcceptance(repoPath, async ({ waited }) => {
        expect(waited).toBe(false)
        resolve()
        await new Promise<void>((done) => {
          releaseFirst = done
        })
      })
    })
    await firstEntered

    const secondPromise = runSerializedWorktreeRemovalAcceptance(repoPath, async ({ waited }) => {
      return waited
    })
    releaseFirst()
    expect(await secondPromise).toBe(true)
  })
})
