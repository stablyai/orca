// Real Git + real shell hook execution for worktree removal archive-hook outcomes (#44907).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WorktreeArchiveHookFailedError } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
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
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
}

async function initRepo(path: string, orcaYaml?: string): Promise<void> {
  await mkdir(path, { recursive: true })
  await git(['init', '-q', '-b', 'main'], path)
  await git(['config', 'user.email', 'removal@example.invalid'], path)
  await git(['config', 'user.name', 'Worktree Removal'], path)
  await git(['config', 'maintenance.auto', 'false'], path)
  await writeFile(join(path, 'seed.txt'), 'seed\n')
  if (orcaYaml !== undefined) {
    await writeFile(join(path, 'orca.yaml'), orcaYaml)
  }
  await git(['add', '-A'], path)
  await git(['commit', '-qm', 'seed'], path)
}

function createTestContext(repo: Repo): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by executeWorktreeRemoval.
  return {
    mainWindow: { isDestroyed: () => true },
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getRepos: () => [repo],
      getRepo: () => repo,
      getSettings: () => ({}),
      getProfileStorageDirectory: () => scratchDir
    },
    runtime: {
      acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
      closeFileWatchersForRemoval: async () => {},
      stopTerminalsForWorktree: async () => ({ stopped: 0 }),
      clearOptimisticReconcileToken: () => {},
      publishWorktreeRemovalChange: () => {},
      releaseRemovedWorktreeHostSessions: () => {}
    },
    worktreeRemovalsInFlight: new Map(),
    options: {}
  } as unknown as WorktreeIpcContext
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-archive-hook-removal-')))
  const recordsDir = join(scratchDir, 'records')
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')(
  'executeWorktreeRemoval archive hook reporting',
  () => {
    it('runs the archive script with hook mode auto and returns no skip or override warning', async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'wt-run')
      const markerPath = join(scratchDir, 'archive-ran.txt')
      const archiveCmd = `printf '%s' "$PWD" > "${markerPath}"`
      await initRepo(repoPath, `scripts:\n  setup: echo setup\n  archive: |\n    ${archiveCmd}\n`)
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/run'], repoPath)

      const repo: Repo = {
        id: 'repo',
        path: repoPath,
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        hookSettings: {
          mode: 'auto',
          scripts: { setup: '', archive: archiveCmd }
        }
      }
      const worktreeId = `repo::${worktreePath}`
      const accepted = await executeWorktreeRemoval(
        createTestContext(repo),
        { worktreeId, force: false, skipArchive: false },
        repo,
        'repo',
        worktreePath,
        'local'
      )
      const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

      expect(await readFile(markerPath, 'utf8')).toBe(worktreePath)
      expect(result.archiveHookSkipped).toBeUndefined()
      expect(result.archiveHookOverride).toBeUndefined()
      expect(existsSync(worktreePath)).toBe(false)
    })

    it('reports archiveHookSkipped when skipArchive bypasses a configured archive script', async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'wt-skip')
      const markerPath = join(scratchDir, 'should-not-exist.txt')
      await initRepo(repoPath, `scripts:\n  archive: |\n    touch "${markerPath}"\n`)
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/skip'], repoPath)

      const repo: Repo = {
        id: 'repo',
        path: repoPath,
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: '' }
        }
      }
      const worktreeId = `repo::${worktreePath}`
      const accepted = await executeWorktreeRemoval(
        createTestContext(repo),
        { worktreeId, force: false, skipArchive: true },
        repo,
        'repo',
        worktreePath,
        'local'
      )
      const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

      expect(existsSync(markerPath)).toBe(false)
      expect(result.archiveHookSkipped).toEqual({ reason: 'skipped' })
      expect(existsSync(worktreePath)).toBe(false)
    })

    it('refuses on failed archive hook, and reports archiveHookOverride when explicitly waived', async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'wt-fail')
      await initRepo(repoPath, 'scripts:\n  archive: |\n    echo "boom" >&2\n    exit 7\n')
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/fail'], repoPath)

      const repo: Repo = {
        id: 'repo',
        path: repoPath,
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0,
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: '' }
        }
      }
      const worktreeId = `repo::${worktreePath}`
      const context = createTestContext(repo)

      await expect(
        executeWorktreeRemoval(
          context,
          { worktreeId, force: false, skipArchive: false, allowFailedArchiveHook: false },
          repo,
          'repo',
          worktreePath,
          'local'
        )
      ).rejects.toThrow(WorktreeArchiveHookFailedError)
      expect(existsSync(worktreePath)).toBe(true)

      const accepted = await executeWorktreeRemoval(
        context,
        { worktreeId, force: false, skipArchive: false, allowFailedArchiveHook: true },
        repo,
        'repo',
        worktreePath,
        'local'
      )
      const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

      expect(result.archiveHookOverride).toMatchObject({
        worktreePath,
        outcome: 'exited',
        exitCode: 7,
        overridden: true
      })
      expect(existsSync(worktreePath)).toBe(false)
    })

    it('reports archiveHookSkipped checkout-missing when removing an already-unregistered worktree', async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'wt-unregistered')
      await initRepo(repoPath, 'scripts:\n  archive: |\n    echo should-not-run\n')
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/unreg'], repoPath)
      await removeTree(worktreePath)
      await git(['worktree', 'prune'], repoPath)

      const repo: Repo = {
        id: 'repo',
        path: repoPath,
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0
      }
      const worktreeId = `repo::${worktreePath}`
      const result = await executeWorktreeRemoval(
        createTestContext(repo),
        { worktreeId, force: true, skipArchive: false },
        repo,
        'repo',
        worktreePath,
        'local'
      )

      expect(result.archiveHookSkipped).toEqual({ reason: 'checkout-missing' })
    })
  }
)
