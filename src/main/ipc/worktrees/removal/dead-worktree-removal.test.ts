// Real Git: deleting dead/prunable worktrees whose directory still exists on disk without `.git`.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type * as WorkspaceHooks from '../../../workspace-hooks/hooks'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { interruptedLocalWorktreeRemovalJob } from '../../../runtime/workspaces/removal/runtime-interrupted-local-worktree-removal'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from './execute-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

const { runHookSpy } = vi.hoisted(() => ({
  runHookSpy: vi.fn(async () => ({ success: true, output: '' }))
}))

vi.mock('../../../workspace-hooks/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceHooks>()
  return {
    ...actual,
    getEffectiveHooks: () => ({ scripts: { setup: '', archive: 'echo should-not-run' } }),
    runHook: runHookSpy
  }
})

let scratchDir = ''

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout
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

function createTestContext(
  repo: { id: string; path: string; displayName: string; badgeColor: string; addedAt: number },
  onMetadataRemoved: () => void
): WorktreeIpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context provides the members read by executeWorktreeRemoval.
  return {
    mainWindow: null,
    store: {
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {
        onMetadataRemoved()
      },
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
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-dead-wt-removal-')))
  runHookSpy.mockClear()
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

describe.skipIf(process.platform === 'win32')('executeWorktreeRemoval for dead worktrees', () => {
  it('escapes limbo for a non-empty .git-less worktree without running archive hooks, touching leftover files, or failing on parent git repos', async () => {
    // Put the dead worktree inside a dirty parent git repository to prove preflight does not walk up into it.
    const parentRepoPath = join(scratchDir, 'parent-repo')
    await initRepo(parentRepoPath)
    await writeFile(join(parentRepoPath, 'parent-dirty.txt'), 'dirty parent\n')

    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(parentRepoPath, 'rd-prod')
    const recordsDir = join(scratchDir, 'records')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/nonroot-prod'], repoPath)
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)

    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    // Simulate `.git` disappearing while leftover files (including a shared-link-named file) remain.
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'preserve me\n')
    const sharedTarget = join(scratchDir, 'shared-env')
    await writeFile(sharedTarget, 'SECRET=1\n')
    await symlink(sharedTarget, join(worktreePath, '.env'))

    const worktreeId = `repo::${worktreePath}`
    const repo = {
      id: 'repo',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '',
      addedAt: 0,
      worktreeSharedPaths: ['.env']
    }
    // Simulate a previous failed removal that pinned this dead prunable row into the sidebar.
    failedWorktreeRemovals.set(worktreeId, {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature/nonroot-prod',
      head,
      deleteBranch: true,
      force: false,
      requestedAt: 1_700_000_000_000,
      failure: {
        message: `Failed to delete worktree at ${worktreePath}. fatal: validation failed, cannot remove working tree: '${worktreePath}/.git' does not exist`,
        failedAt: 1_700_000_000_000
      }
    })

    let metadataRemoved = false
    const context = createTestContext(repo, () => {
      metadataRemoved = true
    })

    const accepted = await executeWorktreeRemoval(
      context,
      { worktreeId, force: false },
      repo,
      'repo',
      worktreePath,
      'local'
    )
    const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

    expect(result).toEqual({})
    expect(runHookSpy).not.toHaveBeenCalled()
    expect(metadataRemoved).toBe(true)
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(false)
    expect(
      (await listWorktreesStrict(repoPath)).some((row) =>
        areWorktreePathsEqual(row.path, worktreePath)
      )
    ).toBe(false)
    expect(await git(['branch', '--list', 'feature/nonroot-prod'], repoPath)).toBe('')
    // Unverified non-empty folder and its files/symlinks remain untouched on disk.
    expect(await readFile(join(worktreePath, 'keep.txt'), 'utf8')).toBe('preserve me\n')
    expect(existsSync(join(worktreePath, '.env'))).toBe(true)
  })

  it('removes an empty .git-less worktree directory and unregisters it cleanly', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'empty-dead-wt')
    const recordsDir = join(scratchDir, 'records')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/empty-dead'], repoPath)
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)

    await removeTree(worktreePath)
    await mkdir(worktreePath, { recursive: true })

    const worktreeId = `repo::${worktreePath}`
    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    let metadataRemoved = false
    const context = createTestContext(repo, () => {
      metadataRemoved = true
    })

    const accepted = await executeWorktreeRemoval(
      context,
      { worktreeId, force: false },
      repo,
      'repo',
      worktreePath,
      'local'
    )
    const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

    expect(result).toEqual({})
    expect(runHookSpy).not.toHaveBeenCalled()
    expect(metadataRemoved).toBe(true)
    expect(existsSync(worktreePath)).toBe(false)
    expect(
      (await listWorktreesStrict(repoPath)).some((row) =>
        areWorktreePathsEqual(row.path, worktreePath)
      )
    ).toBe(false)
    expect(await git(['branch', '--list', 'feature/empty-dead'], repoPath)).toBe('')
  })

  it('escapes Delete-failed limbo when Git already pruned the worktree but a markerless folder remains on disk', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'pruned-dead-wt')
    const recordsDir = join(scratchDir, 'records')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/pruned-dead'], repoPath)
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)

    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'leftover.txt'), 'keep untouched\n')
    await git(['worktree', 'prune'], repoPath)

    const worktreeId = `repo::${worktreePath}`
    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    failedWorktreeRemovals.set(worktreeId, {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature/pruned-dead',
      head,
      deleteBranch: true,
      force: false,
      requestedAt: 1_700_000_000_000,
      failure: {
        message: `Failed to delete worktree at ${worktreePath}.`,
        failedAt: 1_700_000_000_000
      }
    })

    let metadataRemoved = false
    const context = createTestContext(repo, () => {
      metadataRemoved = true
    })

    const accepted = await executeWorktreeRemoval(
      context,
      { worktreeId, force: false },
      repo,
      'repo',
      worktreePath,
      'local'
    )
    const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

    expect(result).toEqual({})
    expect(metadataRemoved).toBe(true)
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(false)
    expect(await readFile(join(worktreePath, 'leftover.txt'), 'utf8')).toBe('keep untouched\n')
    expect(await git(['branch', '--list', 'feature/pruned-dead'], repoPath)).toBe('')
  })

  it('resumes and unregisters an interrupted removal when .git disappeared while leftover files remain', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'interrupted-dead-wt')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/interrupted'], repoPath)
    const gitdir = await readCheckoutMarkerIdentity(worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'leftover.txt'), 'keep me\n')

    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store serves repo/meta/settings lookups used by interrupted removal.
    const store = Object.assign({} as RuntimeStore, {
      getRepos: () => [repo],
      getRepo: () => repo,
      getWorktreeMeta: () => undefined,
      getSettings: () => ({})
    })
    let purged = false
    let notified = false
    const job = interruptedLocalWorktreeRemovalJob(
      {
        worktreeId: `repo::${worktreePath}`,
        repoId: 'repo',
        repoPath,
        worktreePath,
        branch: 'feature/interrupted',
        head,
        gitdir,
        deleteBranch: true,
        force: true,
        requestedAt: 1_700_000_000_000
      },
      {
        store,
        acquireWatcherRemoval: async () => ({ finish: async () => {} }),
        closeWatchers: async () => {},
        preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
        purge: () => {
          purged = true
        },
        onRemoved: () => {
          notified = true
        },
        publish: () => {}
      }
    )

    const result = await job.run(new AbortController().signal)

    expect(result).toEqual({})
    expect(purged).toBe(true)
    expect(notified).toBe(true)
    expect(await readFile(join(worktreePath, 'leftover.txt'), 'utf8')).toBe('keep me\n')
    expect(
      (await listWorktreesStrict(repoPath)).some((row) =>
        areWorktreePathsEqual(row.path, worktreePath)
      )
    ).toBe(false)
  })
})
