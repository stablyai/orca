import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  finishAcceptedWorktreeRemoval,
  loadWorktreeRemovalRecords
} from '../../../workspaces/removal/worktree-background-removal'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { removeRegisteredLocalWorktree } from './remove-registered-local-worktree'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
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
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-ipc-removal-changed-')))
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

it('refuses a checkout that gained a commit while deletion was stopping terminals', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  const recordsDir = join(scratchDir, 'records')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)
  const worktreeId = `repo::${worktreePath}`
  const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
  let committed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by removeRegisteredLocalWorktree.
  const context = {
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getRepo: () => repo
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
      closeFileWatchersForRemoval: async () => {},
      stopTerminalsForWorktree: async () => {
        if (!committed) {
          committed = true
          await writeFile(join(worktreePath, 'later.txt'), 'new work\n')
          await git(['add', '-A'], worktreePath)
          await git(['commit', '-qm', 'during delete'], worktreePath)
        }
        return { stopped: 0 }
      },
      clearOptimisticReconcileToken: () => {},
      releaseRemovedWorktreeHostSessions: () => {},
      publishWorktreeRemovalChange: () => {}
    },
    options: { onWorktreeLifecycle: () => {} }
  } as unknown as WorktreeIpcContext

  const head = await git(['rev-parse', 'HEAD'], worktreePath)
  try {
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
    await expect(finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')).rejects.toThrow(
      'A different checkout is now at'
    )
  } finally {
    // The leftover change must stay on disk in the refused checkout.
    expect(existsSync(join(worktreePath, 'later.txt'))).toBe(true)
  }
})
