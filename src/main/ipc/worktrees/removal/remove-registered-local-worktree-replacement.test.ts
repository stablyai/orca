import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import type * as GitExecFile from '../../../git/command-runner/git-exec-file'
import type * as WorktreeRemoval from '../../../git/worktrees/removal/worktree-removal'
import type * as WorktreeRemovalTable from '../../../workspaces/removal/worktree-removal-table'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../../../workspaces/removal/worktree-background-removal'
import { WORKTREE_METHODS } from '../../../runtime/rpc/methods/workspaces/worktree'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { removeRegisteredLocalWorktree } from './remove-registered-local-worktree'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let onTrashRecorded: ((trashPath: string) => Promise<void>) | undefined
let removeWorktreeFailure: (() => Promise<never>) | undefined
let certifiedListingFailure: Error | undefined
vi.mock('../../../git/worktrees/removal/worktree-removal', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeRemoval>()
  return {
    ...actual,
    removeWorktree: (...args: Parameters<typeof actual.removeWorktree>) =>
      removeWorktreeFailure ? removeWorktreeFailure() : actual.removeWorktree(...args)
  }
})
vi.mock('../../../workspaces/removal/worktree-removal-table', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeRemovalTable>()
  return {
    ...actual,
    recordWorktreeTrashPath: async (worktreeId: string, trashPath: string) => {
      await actual.recordWorktreeTrashPath(worktreeId, trashPath)
      await onTrashRecorded?.(trashPath)
    }
  }
})
vi.mock('../../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsyncBuffer: (...args: Parameters<typeof actual.gitExecFileAsyncBuffer>) =>
      certifiedListingFailure && args[0].includes('-z')
        ? Promise.reject(certifiedListingFailure)
        : actual.gitExecFileAsyncBuffer(...args)
  }
})

let scratchDir = ''

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

async function initRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  await git(['init', '-q'], path)
  await git(['config', 'user.email', 'removal@example.invalid'], path)
  await git(['config', 'user.name', 'Worktree Removal'], path)
  await git(['config', 'maintenance.auto', 'false'], path)
  await writeFile(join(path, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], path)
  await git(['commit', '-qm', 'seed'], path)
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-ipc-removal-replacement-')))
})

afterEach(async () => {
  certifiedListingFailure = undefined
  await removeTree(scratchDir)
})

/** Git deregisters, then fails its recursive delete, so the checkout is moved to trash and recovered. */
async function removeThroughTrashRecovery(): Promise<{
  repo: Repo
  worktreeId: string
  worktreePath: string
  ipcResult: Awaited<ReturnType<typeof finishAcceptedWorktreeRemoval>>
  gateFinishArgs: boolean[]
  metadataRemoved: boolean
  lifecycleEmitted: boolean
}> {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  const recordsDir = join(scratchDir, 'records')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)
  const worktreeId = `repo::${worktreePath}`
  const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }

  let lifecycleEmitted = false
  let metadataRemoved = false
  const gateFinishArgs: boolean[] = []
  removeWorktreeFailure = async () => {
    await removeTree(join(repoPath, '.git', 'worktrees', 'checkout'))
    throw new Error('Directory not empty')
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by removeRegisteredLocalWorktree.
    const context = {
      store: {
        getWorktreeMeta: () => undefined,
        removeWorktreeMeta: () => {
          metadataRemoved = true
        },
        getAllWorktreeMeta: () => ({}),
        getRepos: () => [repo],
        getRepo: () => repo
      },
      runtime: {
        acquireFileWatcherRemoval: async () => ({
          finish: async (removed: boolean) => {
            gateFinishArgs.push(removed)
          }
        }),
        closeFileWatchersForRemoval: async () => {},
        stopTerminalsForWorktree: async () => ({ stopped: 0 }),
        clearOptimisticReconcileToken: () => {},
        publishWorktreeRemovalChange: () => {}
      },
      options: {
        onWorktreeLifecycle: () => {
          lifecycleEmitted = true
        }
      }
    } as unknown as WorktreeIpcContext

    const head = (
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
    ).stdout.trim()
    const accepted = await removeRegisteredLocalWorktree(
      context,
      { worktreeId, force: true },
      repo,
      'repo',
      {
        path: worktreePath,
        head,
        branch: 'refs/heads/feature',
        isBare: false,
        isMainWorktree: false
      },
      'local',
      undefined,
      {},
      false,
      false
    )
    const ipcResult = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')
    return {
      repo,
      worktreeId,
      worktreePath,
      ipcResult,
      gateFinishArgs,
      metadataRemoved,
      lifecycleEmitted
    }
  } finally {
    removeWorktreeFailure = undefined
    onTrashRecorded = undefined
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await closeWorktreeRemovalRecords()
  }
}

// Non-WSL Windows removals take the native path and skip this POSIX recovery branch.
it.skipIf(process.platform === 'win32')(
  'returns replacementCheckoutAtPath from IPC removal and reports removed: false from worktree.rm RPC',
  async () => {
    onTrashRecorded = async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'checkout')
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'replacement'], repoPath)
      await writeFile(join(worktreePath, 'replacement.txt'), 'keep me\n')
    }
    const removal = await removeThroughTrashRecovery()

    expect(removal.ipcResult).toEqual({ replacementCheckoutAtPath: true })
    expect(removal.gateFinishArgs).toEqual([false])
    expect(removal.metadataRemoved).toBe(false)
    expect(removal.lifecycleEmitted).toBe(false)
    expect(existsSync(join(removal.worktreePath, 'replacement.txt'))).toBe(true)

    const rmMethod = WORKTREE_METHODS.find((method) => method.name === 'worktree.rm')
    if (!rmMethod) {
      throw new Error('worktree.rm RPC method not found')
    }
    const rpcResult = await rmMethod.handler(
      {
        worktree: `id:${removal.worktreeId}`,
        hostId: 'local',
        force: true,
        waitForBackgroundRemoval: true
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only these runtime members.
      {
        runtime: {
          listRepos: () => [removal.repo],
          workspaceLifecycle: undefined,
          resolveWorktreeRemovalTarget: async () => ({
            id: removal.worktreeId,
            repoId: removal.repo.id,
            path: removal.worktreePath
          }),
          removeManagedWorktree: async () => ({ replacementCheckoutAtPath: true })
        }
      } as unknown as Parameters<typeof rmMethod.handler>[1]
    )
    expect(rpcResult).toMatchObject({
      removed: false,
      replacementCheckoutAtPath: true
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps records and reports an unconfirmed kept path when Git cannot be read after trash',
  async () => {
    certifiedListingFailure = new Error('git worktree list failed')
    const removal = await removeThroughTrashRecovery()

    expect(removal.ipcResult).toEqual({
      replacementCheckoutAtPath: true,
      replacementCheckoutUnconfirmed: true
    })
    expect(removal.gateFinishArgs).toEqual([false])
    expect(removal.metadataRemoved).toBe(false)
    expect(removal.lifecycleEmitted).toBe(false)
  }
)
