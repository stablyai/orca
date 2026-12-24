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
  loadWorktreeRemovalRecords,
  retryFailedWorktreeRemoval,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import { retryFailedRemovalUnlessRegistered } from '../../../workspaces/removal/worktree-removal-leftover'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import type * as ArchiveHookConfigLookup from '../../../workspace-hooks/archive-hook-config-lookup'
import type * as WorkspaceHooks from '../../../workspace-hooks/hooks'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { interruptedLocalWorktreeRemovalJob } from '../../../runtime/workspaces/removal/runtime-interrupted-local-worktree-removal'
import {
  captureAcceptedCheckoutGuard,
  readCheckoutMarkerIdentity
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { recoverPartialLocalWorktreeRemoval } from '../../../workspaces/removal/local-worktree-removal-recovery'
import { withUnregisteredRemovalCheckouts } from '../../../workspaces/removal/worktree-removal-listing'
import { resolveArchivableCheckout } from '../../../runtime/workspaces/archive/workspace-archive-checkout'
import { removeRuntimeRegisteredLocalWorktree } from '../../../runtime/workspaces/removal/runtime-registered-local-worktree-removal'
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
    getEffectiveHooksAsync: async () => ({
      scripts: { setup: '', archive: 'echo should-not-run' }
    }),
    runHook: runHookSpy
  }
})

vi.mock('../../../workspace-hooks/archive-hook-config-lookup', async (importOriginal) => ({
  ...(await importOriginal<typeof ArchiveHookConfigLookup>()),
  hasEffectiveArchiveScriptAsync: async () => true
}))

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
    mainWindow: { isDestroyed: () => true },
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

    expect(result).toEqual({
      archiveHookSkipped: { reason: 'checkout-missing' },
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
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

    expect(result).toEqual({
      archiveHookSkipped: { reason: 'checkout-missing' },
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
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

    expect(result).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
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

    expect(result).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(purged).toBe(true)
    expect(notified).toBe(true)
    expect(await readFile(join(worktreePath, 'leftover.txt'), 'utf8')).toBe('keep me\n')
    expect(
      (await listWorktreesStrict(repoPath)).some((row) =>
        areWorktreePathsEqual(row.path, worktreePath)
      )
    ).toBe(false)
  })

  it('never recursively deletes an unverified markerless folder during partial-removal recovery', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'markerless-recovery')
    await initRepo(repoPath)
    await git(
      ['worktree', 'add', '-q', worktreePath, '-b', 'feature/markerless-recovery'],
      repoPath
    )
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'never delete\n')
    await git(['worktree', 'prune'], repoPath)

    const result = await recoverPartialLocalWorktreeRemoval({
      error: new Error('verification listing timed out'),
      force: true,
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature/markerless-recovery', head },
      deleteBranch: true,
      closeWatcher: async () => {},
      forbidAnyMarker: true
    })

    expect(result).toEqual({
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(await readFile(join(worktreePath, 'keep.txt'), 'utf8')).toBe('never delete\n')
  })

  it('refuses archiving a dead worktree whose .git link is missing', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'dead-archive')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/dead-archive'], repoPath)
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'leftover\n')

    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store provides repo lookups read by resolveArchivableCheckout.
    const store = Object.assign({} as RuntimeStore, {
      getRepos: () => [repo],
      getRepo: () => repo,
      getWorktreeMeta: () => undefined,
      getSettings: () => ({})
    })

    await expect(
      resolveArchivableCheckout(
        store,
        { id: `repo::${worktreePath}`, repoId: 'repo', path: worktreePath },
        'local'
      )
    ).rejects.toThrow('Only a linked Git worktree that is still on disk can be archived.')
  })

  it('does not emit a misleading pass --run-hooks warning when runtime removal skips hooks for a dead worktree', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'runtime-dead-wt')
    const recordsDir = join(scratchDir, 'records')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/runtime-dead'], repoPath)
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)

    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    const checkoutGuard = await captureAcceptedCheckoutGuard(worktreePath)
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'preserve\n')

    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store provides repo/settings lookups read by runtime removal.
    const store = Object.assign({} as RuntimeStore, {
      getRepos: () => [repo],
      getRepo: () => repo,
      getWorktreeMeta: () => undefined,
      getSettings: () => ({})
    })
    const worktreeId = `repo::${worktreePath}`
    const accepted = await removeRuntimeRegisteredLocalWorktree({
      repo,
      target: { id: worktreeId, repoId: 'repo', path: worktreePath, checkoutGuard },
      registeredWorktree: {
        path: worktreePath,
        head,
        branch: 'refs/heads/feature/runtime-dead',
        isBare: false,
        isMainWorktree: false,
        prunable: true
      },
      removedPushTarget: undefined,
      store,
      localOptions: {},
      hasLocalOptions: false,
      force: false,
      runHooks: true,
      allowFailedArchiveHook: false,
      allowUnverifiedPtyStop: false,
      deleteBranch: true,
      isArchive: false,
      acquireWatcherRemoval: async () => ({ finish: async () => {} }),
      stopPtys: async () => {},
      closeWatchers: async () => {},
      preserveBranchHead: (value) => value ?? {},
      finishRemoval: async () => {},
      onRemoved: () => {},
      publish: () => {}
    })
    const result = await finishAcceptedWorktreeRemoval(accepted, worktreeId, 'local')

    expect(accepted.warning).toBeUndefined()
    expect(runHookSpy).not.toHaveBeenCalled()
    expect(result).toEqual({
      archiveHookSkipped: { reason: 'checkout-missing' },
      branchDeleted: true,
      branchDeleteOutcome: 'deleted'
    })
    expect(await readFile(join(worktreePath, 'keep.txt'), 'utf8')).toBe('preserve\n')
  })

  it('cleans up an already-pruned markerless folder with Orca metadata even without a failed-removal record', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'unregistered-meta-dead')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/unreg-meta'], repoPath)
    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'keep.txt'), 'keep me\n')
    await git(['worktree', 'prune'], repoPath)

    const worktreeId = `repo::${worktreePath}`
    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    let metadataRemoved = false
    const context = createTestContext(repo, () => {
      metadataRemoved = true
    })
    context.store.getWorktreeMeta = () => ({
      displayName: 'unreg-meta',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1_700_000_000_000,
      orcaCreatedAt: 1_700_000_000_000,
      orcaCreationSource: 'desktop'
    })

    const result = await executeWorktreeRemoval(
      context,
      { worktreeId, force: false },
      repo,
      'repo',
      worktreePath,
      'local'
    )

    expect(result).toEqual({ archiveHookSkipped: { reason: 'checkout-missing' } })
    expect(metadataRemoved).toBe(true)
    expect(await readFile(join(worktreePath, 'keep.txt'), 'utf8')).toBe('keep me\n')
  })

  it('drops a stale markerless Delete-failed record when a live checkout replaces the same branch and HEAD', async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'replaced-same-branch')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/recreated'], repoPath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()

    const worktreeId = `repo::${worktreePath}`
    failedWorktreeRemovals.set(worktreeId, {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature/recreated',
      head,
      deleteBranch: true,
      force: false,
      requestedAt: 1_700_000_000_000,
      failure: { message: 'old failure', failedAt: 1_700_000_000_000 }
    })

    const rows = await withUnregisteredRemovalCheckouts('repo', [
      {
        path: worktreePath,
        head,
        branch: 'refs/heads/feature/recreated',
        isBare: false,
        isMainWorktree: false
      }
    ])

    expect(rows[0]?.removalError).toBeUndefined()
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(false)
  })

  it('retries failed removals with a different deleteBranch choice and keeps retained partial-removal registrations retryable until files clear', async () => {
    const [repoPath, worktreePath, recordsDir] = ['repo', 'retry-branch-choice', 'records'].map(
      (n) => join(scratchDir, n)
    )
    await mkdir(recordsDir, { recursive: true })
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature/branch-choice'], repoPath)
    const gitdir = await readCheckoutMarkerIdentity(worktreePath)
    const head = (await git(['rev-parse', 'HEAD'], worktreePath)).trim()
    await loadWorktreeRemovalRecords(recordsDir)

    const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test context store provides repo/meta/settings lookups.
    const store = createTestContext(repo, () => {}).store as unknown as RuntimeStore
    let purged = false
    const makeJob = (rec: Parameters<typeof interruptedLocalWorktreeRemovalJob>[0]) =>
      interruptedLocalWorktreeRemovalJob(rec, {
        store,
        acquireWatcherRemoval: async () => ({ finish: async () => {} }),
        closeWatchers: async () => {},
        preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
        purge: () => {
          purged = true
        },
        onRemoved: () => {},
        publish: () => {}
      })
    const worktreeId = `repo::${worktreePath}`
    const failedRecord = {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature/branch-choice',
      head,
      gitdir,
      deleteBranch: true,
      force: true,
      requestedAt: 1_700_000_000_000,
      failure: { message: 'previous delete failed', failedAt: 1_700_000_000_000 }
    }
    const listed = await listWorktreesStrict(repoPath)
    const branchList = () => git(['branch', '--list', 'feature/branch-choice'], repoPath)
    const tryRetry = async (del: boolean) => {
      let promise: Promise<RemoveWorktreeResult> | undefined
      const ok = await retryFailedRemovalUnlessRegistered(
        worktreeId,
        worktreePath,
        listed,
        {},
        () => (promise = retryFailedWorktreeRemoval(worktreeId, undefined, makeJob, true, del)),
        true
      )
      return { ok, promise }
    }

    await unlink(join(worktreePath, '.git'))
    await writeFile(join(worktreePath, 'busy.tmp'), 'leftover\n')
    failedWorktreeRemovals.set(worktreeId, failedRecord)
    const busy = await tryRetry(false)
    expect(busy.ok).toBe(true)
    await expect(busy.promise).rejects.toThrow('is no longer a Git worktree and files remain')
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(true)
    expect(await branchList()).toContain('feature/branch-choice')

    // Even after Git prunes the registration, retrying a live partial failure with files still on disk stays blocked.
    await git(['worktree', 'prune'], repoPath)
    await expect(
      retryFailedWorktreeRemoval(worktreeId, undefined, makeJob, true, true)
    ).rejects.toThrow('is no longer a Git worktree and files remain')
    expect(await branchList()).toContain('feature/branch-choice')

    await removeTree(worktreePath)
    const afterRm = await tryRetry(false)
    expect(afterRm.ok).toBe(true)
    await afterRm.promise
    expect(purged).toBe(true)
    expect(failedWorktreeRemovals.has(worktreeId)).toBe(false)
    expect(await branchList()).toContain('feature/branch-choice')

    failedWorktreeRemovals.set(worktreeId, { ...failedRecord, deleteBranch: false })
    await retryFailedWorktreeRemoval(worktreeId, undefined, makeJob, true, true)
    expect(await branchList()).toBe('')

    pendingWorktreeRemovals.set(worktreeId, { ...failedRecord, deleteBranch: true })
    expect(() => waitForPendingWorktreeRemoval(worktreeId, undefined, false)).toThrow(
      'different branch choice'
    )
  })
})
