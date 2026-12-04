// Real Git + real shell hook execution for worktree removal archive-hook outcomes (#44907).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  loadWorktreeRemovalRecords,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { removeRuntimeRegisteredLocalWorktree } from '../../../runtime/workspaces/removal/runtime-registered-local-worktree-removal'
import { printHookWarning } from '../../../../cli/workspaces/worktree-removal-warnings'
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

function createTestContext(
  repo: Repo,
  options: { onWatcherGateFinish?: () => Promise<void> } = {}
): WorktreeIpcContext {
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
      acquireFileWatcherRemoval: async () => ({
        finish: async () => {
          await options.onWatcherGateFinish?.()
        }
      }),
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
      expect(result.archiveHookRan).toBe(true)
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

    it('delivers archiveHookSkipped to concurrent callers joining an in-flight background removal', async () => {
      const repoPath = join(scratchDir, 'repo')
      const ipcWorktreePath = join(scratchDir, 'wt-join-ipc')
      const runtimeWorktreePath = join(scratchDir, 'wt-join-runtime')
      await initRepo(repoPath, 'scripts:\n  archive: |\n    echo should-not-run\n')
      await git(['worktree', 'add', '-q', ipcWorktreePath, '-b', 'feature/join-ipc'], repoPath)
      await git(
        ['worktree', 'add', '-q', runtimeWorktreePath, '-b', 'feature/join-runtime'],
        repoPath
      )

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

      // IPC path: hold watcher gate finish so a joining caller deterministically attaches before settlement.
      let releaseIpcGate!: () => void
      const ipcGateHeld = new Promise<void>((resolve) => {
        releaseIpcGate = resolve
      })
      const ipcWorktreeId = `repo::${ipcWorktreePath}`
      const ipcAccepted = await executeWorktreeRemoval(
        createTestContext(repo, { onWatcherGateFinish: () => ipcGateHeld }),
        { worktreeId: ipcWorktreeId, force: false, skipArchive: true },
        repo,
        'repo',
        ipcWorktreePath,
        'local'
      )
      expect(ipcAccepted.removing).toBe(true)
      const joinedIpc = waitForPendingWorktreeRemoval(ipcWorktreeId, 'local')
      expect(joinedIpc).toBeDefined()
      releaseIpcGate()
      const ipcJoinedResult = await joinedIpc
      expect(ipcJoinedResult?.archiveHookSkipped).toEqual({ reason: 'skipped' })

      // Runtime path: CLI starts deletion without --run-hooks while a concurrent desktop caller joins.
      let releaseRuntimeFinish!: () => void
      const runtimeFinishHeld = new Promise<void>((resolve) => {
        releaseRuntimeFinish = resolve
      })
      const registeredWorktree = (await listWorktreesStrict(repoPath)).find(
        (entry) => entry.path === runtimeWorktreePath
      )
      expect(registeredWorktree).toBeDefined()
      const runtimeWorktreeId = `repo::${runtimeWorktreePath}`
      const runtimeAccepted = await removeRuntimeRegisteredLocalWorktree({
        repo,
        target: { id: runtimeWorktreeId, repoId: repo.id, path: runtimeWorktreePath },
        registeredWorktree: registeredWorktree!,
        removedPushTarget: undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store slice read by runtime removal.
        store: {
          getWorktreeMeta: () => undefined,
          removeWorktreeMeta: () => {},
          getAllWorktreeMeta: () => ({}),
          getRepos: () => [repo],
          getRepo: () => repo,
          getSettings: () => ({})
        } as never,
        localOptions: {},
        hasLocalOptions: false,
        force: false,
        runHooks: false,
        allowFailedArchiveHook: false,
        allowUnverifiedPtyStop: true,
        deleteBranch: true,
        isArchive: false,
        acquireWatcherRemoval: async () => ({ finish: async () => {} }),
        stopPtys: async () => {},
        closeWatchers: async () => {},
        preserveBranchHead: (result) => result ?? {},
        finishRemoval: async () => {
          await runtimeFinishHeld
        },
        onRemoved: () => {},
        publish: () => {}
      })
      expect(runtimeAccepted.removing).toBe(true)
      const joinedRuntime = waitForPendingWorktreeRemoval(runtimeWorktreeId, 'local')
      expect(joinedRuntime).toBeDefined()
      releaseRuntimeFinish()
      const runtimeJoinedResult = await joinedRuntime
      expect(runtimeJoinedResult?.archiveHookSkipped).toEqual({ reason: 'skipped' })
      expect(runtimeJoinedResult?.warning).toContain('archive hook skipped')
    })

    it('reports archiveHookSkipped not-attempted (not checkout-missing) when force-deleting an existing orphan checkout directory', async () => {
      const repoPath = join(scratchDir, 'repo')
      const worktreePath = join(scratchDir, 'wt-orphan-existing')
      await initRepo(repoPath, 'scripts:\n  archive: |\n    echo should-not-run\n')
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/orphan'], repoPath)
      const gitFile = (await readFile(join(worktreePath, '.git'), 'utf-8')).trim()
      const gitdir = gitFile.replace(/^gitdir:\s*/, '')
      await removeTree(gitdir)

      const repo: Repo = {
        id: 'repo',
        path: repoPath,
        displayName: 'repo',
        badgeColor: '',
        addedAt: 0
      }
      const worktreeId = `repo::${worktreePath}`
      const context = createTestContext(repo)
      context.store.getWorktreeMeta = () => ({
        displayName: 'orphan',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        createdAt: 1
      })

      const result = await executeWorktreeRemoval(
        context,
        { worktreeId, force: true, skipArchive: false },
        repo,
        'repo',
        worktreePath,
        'local'
      )

      expect(result.archiveHookSkipped).toEqual({ reason: 'not-attempted' })
      expect(existsSync(worktreePath)).toBe(false)
    })

    it('prints CLI warnings for archiveHookSkipped when warning text is omitted', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        printHookWarning({ archiveHookSkipped: { reason: 'skipped' } }, false)
        printHookWarning({ archiveHookSkipped: { reason: 'not-attempted' } }, false)
        printHookWarning({ archiveHookSkipped: { reason: 'checkout-missing' } }, false)
        printHookWarning(
          { warning: 'already warned', archiveHookSkipped: { reason: 'skipped' } },
          false
        )
        printHookWarning({ archiveHookSkipped: { reason: 'skipped' } }, true)

        expect(errSpy).toHaveBeenCalledTimes(4)
        expect(errSpy).toHaveBeenNthCalledWith(
          1,
          "warning: archive script didn't run; pass --run-hooks to run it, or run it manually from the repository."
        )
        expect(errSpy).toHaveBeenNthCalledWith(
          2,
          "warning: archive script didn't run because the unregistered worktree checkout was deleted directly; run the archive script manually from the repository if cleanup is still needed."
        )
        expect(errSpy).toHaveBeenNthCalledWith(
          3,
          "warning: archive script didn't run because the worktree checkout was already missing."
        )
        expect(errSpy).toHaveBeenNthCalledWith(4, 'warning: already warned')
      } finally {
        errSpy.mockRestore()
      }
    })
  }
)
