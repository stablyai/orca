import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../../../workspaces/removal/worktree-background-removal'
import { trackRunningNotebookKernel } from '../../../notebook/running-notebook-kernels'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
const noop = () => {}
const asyncNoop = async () => {}
const git = async (args: string[], cwd: string) =>
  (await execFileAsync('git', args, { cwd })).stdout

function makeCtx(repo: Repo): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies only members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: noop,
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: asyncNoop }),
      closeFileWatchersForRemoval: asyncNoop,
      stopTerminalsForWorktree: async () => ({ stopped: 0 }),
      clearOptimisticReconcileToken: noop,
      publishWorktreeRemovalChange: noop,
      releaseRemovedWorktreeHostSessions: noop
    }
  } as unknown as WorktreeIpcContext
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-notebook-removal-')))
  await mkdir(join(scratchDir, 'records'), { recursive: true })
  await loadWorktreeRemovalRecords(join(scratchDir, 'records'))
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')('executeWorktreeRemoval notebook kernels', () => {
  it('stops a kernel running in the workspace before the checkout is deleted', async () => {
    const repoPath = join(scratchDir, 'repo')
    await git(['init', '-q', '-b', 'main', repoPath], scratchDir)
    await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
    await git(['add', '-A'], repoPath)
    await git(
      ['-c', 'user.email=a@b.invalid', '-c', 'user.name=t', 'commit', '-qm', 'seed'],
      repoPath
    )
    const wt = join(scratchDir, 'wt1')
    await git(['worktree', 'add', '-q', wt, '-b', 'feature/nb'], repoPath)
    await mkdir(join(wt, 'notebooks'))
    const repo: Repo = {
      id: 'repo',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0
    }

    let exit: () => void = () => {}
    const exited = new Promise<void>((resolve) => {
      exit = resolve
    })
    let stopRequested: () => void = () => {}
    const stopRequest = new Promise<void>((resolve) => {
      stopRequested = resolve
    })
    const shutdown = vi.fn(() => stopRequested())
    trackRunningNotebookKernel({
      cwd: join(wt, 'notebooks'),
      python: 'python3',
      shutdown,
      exited
    })

    let removed = false
    const removal = executeWorktreeRemoval(
      makeCtx(repo),
      { worktreeId: `repo::${wt}`, force: false, skipArchive: false },
      repo,
      'repo',
      wt,
      'local'
    )
      .then((accepted) => finishAcceptedWorktreeRemoval(accepted, `repo::${wt}`, 'local'))
      .then(() => {
        removed = true
      })
    await stopRequest
    // A real Git round trip gives an unawaited removal time to start deleting.
    await git(['status', '--short'], repoPath)
    expect(existsSync(wt)).toBe(true)
    expect(removed).toBe(false)

    exit()
    await removal

    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(existsSync(wt)).toBe(false)
  })
})
