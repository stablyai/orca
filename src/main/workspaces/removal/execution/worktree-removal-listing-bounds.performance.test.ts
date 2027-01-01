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
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { Repo } from '#shared/repository/repo-types'
import type * as GitExecFile from '../../../git/command-runner/git-exec-file'
import type * as WorktreeSparseState from '../../../git/worktrees/sparse-checkout/worktree-sparse-state'
import type * as WorkspaceHooks from '../../../workspace-hooks/hooks'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { clearSparseCheckoutStateCache } from '../../../git/worktrees/sparse-checkout/worktree-sparse-checkout-cache'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../worktree-removal-table'
import { loadWorktreeRemovalRecords } from '../worktree-background-removal'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import type { WorktreeRemovalContext } from './worktree-removal-request'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

const { counts, hookState } = vi.hoisted(() => {
  const state: {
    onRun: (() => Promise<void>) | undefined
  } = {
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

function createContext(repo: Repo, mainWindow: BrowserWindow): WorktreeRemovalContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by executeWorktreeRemoval.
  return {
    mainWindow,
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [],
      getRepos: () => [repo],
      getRepo: (id: string) => (id === repo.id ? repo : undefined),
      getSettings: () => ({}),
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      parts: {
        browser: { releaseRemovedWorktreeHostSessions: () => {} },
        commands: {
          acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
          closeFileWatchersForRemoval: async () => {}
        },
        stops: { stopTerminalsForWorktree: async () => ({ stopped: 0 }) },
        workspaces: { clearOptimisticReconcileToken: () => {} },
        workspaceRemoval: {
          publishWorktreeRemovalChange: (repoId: string) =>
            notifyWorktreesChanged(mainWindow, repoId)
        }
      }
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeRemovalContext
}

beforeEach(async () => {
  counts.worktreeList = 0
  counts.sparseProbe = 0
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
    await writeFile(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo archive\n')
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

    expect(counts.worktreeList).toBe(2)
    expect(counts.sparseProbe).toBe(0)
    expect(existsSync(uncommittedFile)).toBe(true)
  })
})
