// Real Git: a checkout swapped in at the path must survive both Git's delete and recovery.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import {
  assertCheckoutNotReplaced,
  retryFailedRemovalUnlessRegistered
} from '../../../workspaces/removal/worktree-removal-leftover'
import { cleanupLocalOrphanedWorktreeDirectory } from '../../../workspaces/removal/local-orphaned-worktree-cleanup'
import { recoverPartialLocalWorktreeRemoval } from '../../../workspaces/removal/local-worktree-removal-recovery'
import {
  loadWorktreeRemovalRecords,
  resumeInterruptedWorktreeRemovals,
  retryFailedWorktreeRemoval,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import type * as AsarFs from '../../../filesystem/asar-transparent-fs'
import type * as HostTreeRemoval from '../../../filesystem/host-tree-removal'
import type * as WorktreeRemoval from '../../../git/worktrees/removal/worktree-removal'
import type * as WorktreeRemovalTable from '../../../workspaces/removal/worktree-removal-table'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  readWorktreeRemovalRecords,
  writeWorktreeRemovalRecords
} from '../../../workspaces/removal/worktree-removal-records'
import {
  renameDirectoryToWorktreeTrash,
  sweepStaleWorktreeTrash
} from '../../../workspaces/removal/worktree-trash'
import { interruptedLocalWorktreeRemovalJob } from './runtime-interrupted-local-worktree-removal'
import { finishRuntimeLocalWorktreeRemoval } from './runtime-local-worktree-removal-finish'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let onTrashRecorded: ((trashPath: string) => Promise<void>) | undefined
let onRenameHook:
  | ((from: string, to: string, realRename: typeof AsarFs.rename) => Promise<void>)
  | undefined
let onRemoveHostTree: ((targetPath: string) => void) | undefined
let removeWorktreeFailure: Error | undefined
vi.mock('../../../git/worktrees/removal/worktree-removal', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeRemoval>()
  return {
    ...actual,
    removeWorktree: (...args: Parameters<typeof actual.removeWorktree>) =>
      removeWorktreeFailure ? Promise.reject(removeWorktreeFailure) : actual.removeWorktree(...args)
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
vi.mock('../../../filesystem/asar-transparent-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof AsarFs>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (onRenameHook) {
        return onRenameHook(from, to, actual.rename)
      }
      return actual.rename(from, to)
    }
  }
})
vi.mock('../../../filesystem/host-tree-removal', async (importOriginal) => {
  const actual = await importOriginal<typeof HostTreeRemoval>()
  return {
    ...actual,
    removeHostTree: async (targetPath: string, options?: { signal?: AbortSignal }) => {
      onRemoveHostTree?.(targetPath)
      return actual.removeHostTree(targetPath, options)
    }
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
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-removal-identity-')))
})

afterEach(async () => {
  await removeTree(scratchDir)
})

async function replaceWithOtherRepoCheckout(): Promise<{
  repoPath: string
  worktreePath: string
  record: { worktreePath: string; gitdir: string | undefined }
}> {
  const repoPath = join(scratchDir, 'repo')
  const otherRepoPath = join(scratchDir, 'other')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await initRepo(otherRepoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const record = { worktreePath, gitdir: await readCheckoutMarkerIdentity(worktreePath) }
  // The accepted registration is gone and another repo's checkout now sits at the path.
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'other'], otherRepoPath)
  await writeFile(join(worktreePath, 'work.txt'), 'unsaved\n')
  return { repoPath, worktreePath, record }
}

it('keeps another repo checkout recreated at the path instead of recovering into it', async () => {
  const { repoPath, worktreePath, record } = await replaceWithOtherRepoCheckout()
  const accepted: GitWorktreeInfo = {
    path: worktreePath,
    branch: 'refs/heads/feature',
    head: '',
    isMainWorktree: false,
    isBare: false
  }

  await expect(
    finishRuntimeLocalWorktreeRemoval(
      {
        repo: { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 },
        target: { id: 'repo::feature' },
        removedPushTarget: undefined,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal throws before any store read.
        store: {} as RuntimeStore,
        localOptions: {},
        force: true,
        deleteBranch: false,
        closeWatchers: async () => {},
        preserveBranchHead: (value) => value ?? {},
        finishRemoval: async () => {}
      },
      accepted,
      { finish: async () => {} },
      undefined,
      () => assertCheckoutNotReplaced(record)
    )
  ).rejects.toThrow()

  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
})

it('rechecks identity right before recovery deletes a leftover', async () => {
  const { repoPath, worktreePath, record } = await replaceWithOtherRepoCheckout()

  await expect(
    recoverPartialLocalWorktreeRemoval({
      error: new Error('git worktree remove failed'),
      force: true,
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature', head: '' },
      deleteBranch: false,
      closeWatcher: async () => {},
      beforeLeftoverDelete: () => assertCheckoutNotReplaced(record)
    })
  ).rejects.toThrow('A different checkout is now at')

  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
})

it('refuses a checkout restored during watcher teardown even without a pre-recorded marker', async () => {
  const repoPath = join(scratchDir, 'repo')
  const otherRepoPath = join(scratchDir, 'other')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await initRepo(otherRepoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)

  await expect(
    recoverPartialLocalWorktreeRemoval({
      error: new Error('git worktree remove failed'),
      force: true,
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature', head: '' },
      deleteBranch: false,
      closeWatcher: async () => {
        await git(['worktree', 'add', '-q', worktreePath, '-b', 'other'], otherRepoPath)
        await writeFile(join(worktreePath, 'work.txt'), 'unsaved\n')
      }
    })
  ).rejects.toThrow('A different checkout is now at')

  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
  expect(existsSync(join(worktreePath, '.git'))).toBe(true)
})

it('refuses a foreign checkout even when expectedMarker matched a pre-existing foreign .git', async () => {
  const { repoPath, worktreePath, record } = await replaceWithOtherRepoCheckout()

  await expect(
    recoverPartialLocalWorktreeRemoval({
      error: new Error('git worktree remove failed'),
      force: true,
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature', head: '' },
      deleteBranch: false,
      closeWatcher: async () => {},
      expectedMarker: await readCheckoutMarkerIdentity(worktreePath)
    })
  ).rejects.toThrow('A different checkout is now at')

  expect(record.gitdir).toBeDefined()
  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
})

it('refuses a checkout restored during orphan-cleanup watcher teardown', async () => {
  const repoPath = join(scratchDir, 'repo')
  const otherRepoPath = join(scratchDir, 'other')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await initRepo(otherRepoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitFile = join(worktreePath, '.git')
  const savedGitFile = await import('node:fs/promises').then((fs) => fs.readFile(gitFile, 'utf8'))
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(gitFile, savedGitFile)

  await expect(
    cleanupLocalOrphanedWorktreeDirectory(repoPath, worktreePath, {}, async () => {
      await removeTree(worktreePath)
      await git(['worktree', 'add', '-q', worktreePath, '-b', 'other'], otherRepoPath)
      await writeFile(join(worktreePath, 'work.txt'), 'unsaved\n')
    })
  ).rejects.toThrow('A different checkout is now at')

  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
  expect(existsSync(join(worktreePath, '.git'))).toBe(true)
})

it('refuses a markerless directory swapped in during orphan-cleanup watcher teardown', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitFile = join(worktreePath, '.git')
  const savedGitFile = await import('node:fs/promises').then((fs) => fs.readFile(gitFile, 'utf8'))
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(gitFile, savedGitFile)

  await expect(
    cleanupLocalOrphanedWorktreeDirectory(repoPath, worktreePath, {}, async () => {
      await removeTree(worktreePath)
      await mkdir(worktreePath, { recursive: true })
      await writeFile(join(worktreePath, 'work.txt'), 'unsaved\n')
    })
  ).rejects.toThrow('A different checkout is now at')

  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
})

it('refuses a markerless directory swapped in during recovery watcher teardown', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitFile = join(worktreePath, '.git')
  const savedGitFile = await import('node:fs/promises').then((fs) => fs.readFile(gitFile, 'utf8'))
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(gitFile, savedGitFile)

  await expect(
    recoverPartialLocalWorktreeRemoval({
      error: new Error('git worktree remove failed'),
      force: true,
      canonicalWorktreePath: worktreePath,
      repoPath,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/feature', head: '' },
      deleteBranch: false,
      closeWatcher: async () => {
        await removeTree(worktreePath)
        await mkdir(worktreePath, { recursive: true })
        await writeFile(join(worktreePath, 'work.txt'), 'unsaved\n')
      }
    })
  ).rejects.toThrow('A different checkout is now at')

  expect(existsSync(join(worktreePath, 'work.txt'))).toBe(true)
})

const FIXED_TIMESTAMP = 1_700_000_000_000

function testRuntimeStore(repoPath: string): RuntimeStore {
  const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store only serves repo/meta/settings lookups used by interrupted removal.
  return Object.assign({} as RuntimeStore, {
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta: () => undefined,
    getSettings: () => ({})
  })
}

it('preserves a folder restored at the original path when retrying a trashed workspace delete', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, '.orca-trash-6b70dd92-fa0b-433e-b29e-44b70c00c34a')
  const recordsDir = join(scratchDir, 'records')
  await mkdir(recordsDir, { recursive: true })
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const savedGitFile = await import('node:fs/promises').then((fs) =>
    fs.readFile(join(worktreePath, '.git'), 'utf8')
  )
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, '.git'), savedGitFile)
  await writeFile(join(worktreePath, 'old.txt'), 'old\n')

  const trashPath = await renameDirectoryToWorktreeTrash(worktreePath)
  expect(trashPath).toMatch(/[/\\]\.orca-trash-[0-9a-f-]{36}$/i)
  expect(existsSync(worktreePath)).toBe(false)

  // Restore a completely different folder at the original path before the retry runs.
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, 'restored.txt'), 'keep me\n')

  const worktreeId = 'repo::feature'
  const record = {
    worktreeId,
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath: trashPath!,
    branch: 'feature',
    head: '',
    gitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP,
    failure: { message: 'previous delete failed', failedAt: FIXED_TIMESTAMP }
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  expect((await readWorktreeRemovalRecords(recordsDir))[0]?.trashPath).toBe(trashPath)

  try {
    await loadWorktreeRemovalRecords(recordsDir)
    let retryPromise: Promise<RemoveWorktreeResult> | undefined
    const accepted = await retryFailedRemovalUnlessRegistered(
      worktreeId,
      worktreePath,
      [],
      {},
      () => {
        retryPromise = retryFailedWorktreeRemoval(
          worktreeId,
          undefined,
          (rec) =>
            interruptedLocalWorktreeRemovalJob(rec, {
              store: testRuntimeStore(repoPath),
              acquireWatcherRemoval: async () => ({ finish: async () => {} }),
              closeWatchers: async () => {},
              preservedBranchCleanup: {
                preserveHead: (value) => value ?? {},
                remember: () => {}
              },
              purge: () => {},
              onRemoved: () => {},
              publish: () => {}
            }),
          true,
          false
        )
        return retryPromise
      },
      true
    )
    expect(accepted).toBe(true)
    await retryPromise
  } finally {
    failedWorktreeRemovals.delete(worktreeId)
    await closeWorktreeRemovalRecords()
  }

  expect(existsSync(trashPath!)).toBe(false)
  expect(existsSync(join(worktreePath, 'restored.txt'))).toBe(true)
})

it('preserves unrecorded sibling .orca-trash-* folders during startup sweep', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const liveWorktree = join(workspaceRoot, 'live-wt')
  const unrecordedTrash = join(workspaceRoot, '.orca-trash-11111111-2222-3333-4444-555555555555')
  await mkdir(liveWorktree, { recursive: true })
  await writeFile(join(liveWorktree, 'keep.txt'), 'live\n')
  await mkdir(join(unrecordedTrash, 'nested'), { recursive: true })
  await writeFile(join(unrecordedTrash, 'nested', 'keep.txt'), 'unrecorded\n')

  const result = await sweepStaleWorktreeTrash([workspaceRoot])

  expect(result.removed).toBe(0)
  expect(existsSync(join(unrecordedTrash, 'nested', 'keep.txt'))).toBe(true)
  expect(existsSync(join(liveWorktree, 'keep.txt'))).toBe(true)
})

it('preserves a folder renamed to .orca-trash-* before its removal record is persisted', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const worktreePath = join(workspaceRoot, 'checkout')
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, 'inflight.txt'), 'keep\n')

  const trashPath = await renameDirectoryToWorktreeTrash(worktreePath)
  expect(trashPath).toMatch(/[/\\]\.orca-trash-[0-9a-f-]{36}$/i)

  const result = await sweepStaleWorktreeTrash([workspaceRoot])

  expect(result.removed).toBe(0)
  expect(existsSync(join(trashPath!, 'inflight.txt'))).toBe(true)
})

it('deletes a recorded pending trashPath only via startup recovery after restart', async () => {
  const repoPath = join(scratchDir, 'repo')
  const workspaceRoot = join(scratchDir, 'workspaces')
  const worktreePath = join(workspaceRoot, 'checkout')
  const recordsDir = join(scratchDir, 'records')
  await initRepo(repoPath)
  const trashPath = join(workspaceRoot, '.orca-trash-22222222-3333-4444-8555-666666666666')
  await mkdir(trashPath, { recursive: true })
  await writeFile(join(trashPath, 'old.txt'), 'old\n')

  const worktreeId = 'repo::checkout'
  await mkdir(recordsDir, { recursive: true })
  await writeWorktreeRemovalRecords(recordsDir, () => [
    {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      trashPath,
      branch: 'feature',
      head: '',
      deleteBranch: false,
      force: true,
      requestedAt: FIXED_TIMESTAMP
    }
  ])

  try {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await loadWorktreeRemovalRecords(recordsDir)

    const sweep = await sweepStaleWorktreeTrash([workspaceRoot])
    expect(sweep.removed).toBe(0)
    expect(existsSync(trashPath)).toBe(true)

    resumeInterruptedWorktreeRemovals((record) =>
      interruptedLocalWorktreeRemovalJob(record, {
        store: testRuntimeStore(repoPath),
        acquireWatcherRemoval: async () => ({ finish: async () => {} }),
        closeWatchers: async () => {},
        preservedBranchCleanup: {
          preserveHead: (value) => value ?? {},
          remember: () => {}
        },
        purge: () => {},
        onRemoved: () => {},
        publish: () => {}
      })
    )
    await waitForPendingWorktreeRemoval(worktreeId)
  } finally {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await closeWorktreeRemovalRecords()
  }

  expect(existsSync(trashPath)).toBe(false)
  expect(await readWorktreeRemovalRecords(recordsDir)).toEqual([])
})

it('keeps a failed rollback and rescue .orca-trash-* folder intact across restart and sweep with no trashPath persisted', async () => {
  const repoPath = join(scratchDir, 'repo')
  const workspaceRoot = join(scratchDir, 'workspaces')
  const worktreePath = join(workspaceRoot, 'checkout')
  const recordsDir = join(scratchDir, 'records')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  await writeFile(join(worktreePath, 'replacement.txt'), 'keep me\n')

  const worktreeId = 'repo::checkout'
  await mkdir(recordsDir, { recursive: true })
  await writeWorktreeRemovalRecords(recordsDir, () => [
    {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      branch: 'feature',
      head: '',
      gitdir,
      deleteBranch: false,
      force: true,
      requestedAt: FIXED_TIMESTAMP
    }
  ])

  let trappedTrashPath: string | undefined
  let renameCount = 0
  onRenameHook = async (from, to, realRename) => {
    renameCount += 1
    if (renameCount === 1) {
      await realRename(from, to)
      trappedTrashPath = to
      // Simulate a replacement checkout whose .git marker does not match expectedMarker.
      await writeFile(join(to, '.git'), 'gitdir: /unrelated/other-worktree\n')
      return
    }
    throw Object.assign(new Error('EACCES: simulated rollback/rescue failure'), { code: 'EACCES' })
  }

  try {
    await expect(
      renameDirectoryToWorktreeTrash(worktreePath, { expectedMarker: gitdir })
    ).rejects.toThrow('A different checkout is now at')
  } finally {
    onRenameHook = undefined
  }

  expect(trappedTrashPath).toMatch(/[/\\]\.orca-trash-[0-9a-f-]{36}$/i)
  expect(existsSync(join(trappedTrashPath!, 'replacement.txt'))).toBe(true)
  expect((await readWorktreeRemovalRecords(recordsDir))[0]?.trashPath).toBeUndefined()

  // Reset module state to simulate a fresh process where any process-local rollback set is lost.
  vi.resetModules()
  const [freshTrash, freshBackground, freshTable, freshInterrupted] = await Promise.all([
    import('../../../workspaces/removal/worktree-trash'),
    import('../../../workspaces/removal/worktree-background-removal'),
    import('../../../workspaces/removal/worktree-removal-table'),
    import('./runtime-interrupted-local-worktree-removal')
  ])

  try {
    await freshBackground.loadWorktreeRemovalRecords(recordsDir)

    const sweep = await freshTrash.sweepStaleWorktreeTrash([workspaceRoot])
    expect(sweep.removed).toBe(0)
    expect(existsSync(join(trappedTrashPath!, 'replacement.txt'))).toBe(true)

    freshBackground.resumeInterruptedWorktreeRemovals((record) =>
      freshInterrupted.interruptedLocalWorktreeRemovalJob(record, {
        store: testRuntimeStore(repoPath),
        acquireWatcherRemoval: async () => ({ finish: async () => {} }),
        closeWatchers: async () => {},
        preservedBranchCleanup: {
          preserveHead: (value) => value ?? {},
          remember: () => {}
        },
        purge: () => {},
        onRemoved: () => {},
        publish: () => {}
      })
    )
    await freshBackground.waitForPendingWorktreeRemoval(worktreeId)?.catch(() => {})
  } finally {
    freshTable.pendingWorktreeRemovals.clear()
    freshTable.failedWorktreeRemovals.clear()
    await freshTable.closeWorktreeRemovalRecords()
  }

  expect(existsSync(join(trappedTrashPath!, 'replacement.txt'))).toBe(true)
})

it('never has both startup sweep and recovery delete the same recorded trashPath', async () => {
  const repoPath = join(scratchDir, 'repo')
  const workspaceRoot = join(scratchDir, 'workspaces')
  const worktreePath = join(workspaceRoot, 'checkout')
  const recordsDir = join(scratchDir, 'records')
  await initRepo(repoPath)
  const trashPath = join(workspaceRoot, '.orca-trash-33333333-4444-4555-8666-777777777777')
  await mkdir(trashPath, { recursive: true })
  await writeFile(join(trashPath, 'old.txt'), 'old\n')

  const worktreeId = 'repo::checkout'
  await mkdir(recordsDir, { recursive: true })
  await writeWorktreeRemovalRecords(recordsDir, () => [
    {
      worktreeId,
      repoId: 'repo',
      repoPath,
      worktreePath,
      trashPath,
      branch: 'feature',
      head: '',
      deleteBranch: false,
      force: true,
      requestedAt: FIXED_TIMESTAMP
    }
  ])

  const deletedTargets: string[] = []
  onRemoveHostTree = (targetPath) => {
    deletedTargets.push(targetPath)
  }

  try {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await loadWorktreeRemovalRecords(recordsDir)

    const [sweep] = await Promise.all([
      sweepStaleWorktreeTrash([workspaceRoot]),
      (async () => {
        resumeInterruptedWorktreeRemovals((record) =>
          interruptedLocalWorktreeRemovalJob(record, {
            store: testRuntimeStore(repoPath),
            acquireWatcherRemoval: async () => ({ finish: async () => {} }),
            closeWatchers: async () => {},
            preservedBranchCleanup: {
              preserveHead: (value) => value ?? {},
              remember: () => {}
            },
            purge: () => {},
            onRemoved: () => {},
            publish: () => {}
          })
        )
        await waitForPendingWorktreeRemoval(worktreeId)
      })()
    ])

    expect(sweep.removed).toBe(0)
    expect(deletedTargets.filter((target) => target === trashPath)).toEqual([trashPath])
    expect(existsSync(trashPath)).toBe(false)
  } finally {
    onRemoveHostTree = undefined
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await closeWorktreeRemovalRecords()
  }
})

it('rescues a replacement folder out of .orca-trash-* if post-rename verification fails and rollback cannot restore the original path', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const worktreePath = join(workspaceRoot, 'checkout')
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, 'replacement.txt'), 'keep me\n')

  // Wrong expectedMarker triggers post-rename mismatch; a non-empty original path cannot happen in single-thread without racing,
  // so verify that even on rollback, nothing matching .orca-trash-* remains and replacement.txt survives a sweep.
  await expect(
    renameDirectoryToWorktreeTrash(worktreePath, { expectedMarker: 'nonexistent#999' })
  ).rejects.toThrow('A different checkout is now at')

  const sweep = await sweepStaleWorktreeTrash([workspaceRoot])
  expect(sweep.removed).toBe(0)
  expect(existsSync(join(worktreePath, 'replacement.txt'))).toBe(true)
})

it('does not purge metadata or emit removed when a live checkout occupies the original path during trash deletion', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'replacement'], repoPath)
  const trashPath = join(scratchDir, '.orca-trash-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
  await mkdir(trashPath, { recursive: true })
  await writeFile(join(trashPath, 'old.txt'), 'old\n')

  let purged = false
  let notified = false
  const job = interruptedLocalWorktreeRemovalJob(
    {
      worktreeId: 'repo::replacement',
      repoId: 'repo',
      repoPath,
      worktreePath,
      trashPath,
      branch: 'old-branch',
      head: '',
      deleteBranch: false,
      force: true,
      requestedAt: FIXED_TIMESTAMP
    },
    {
      store: testRuntimeStore(repoPath),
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

  expect(result).toEqual({ replacementCheckoutAtPath: true })
  expect(existsSync(trashPath)).toBe(false)
  expect(existsSync(worktreePath)).toBe(true)
  expect(purged).toBe(false)
  expect(notified).toBe(false)
})

it('does not purge metadata or emit removed when a replacement checkout is registered after trash rename', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const savedGitFile = await import('node:fs/promises').then((fs) =>
    fs.readFile(join(worktreePath, '.git'), 'utf8')
  )
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, '.git'), savedGitFile)
  await writeFile(join(worktreePath, 'old.txt'), 'old\n')
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)

  let recordedTrashPath: string | undefined
  let purged = false
  onTrashRecorded = async (trashPath) => {
    recordedTrashPath = trashPath
    // Recreate a live checkout at the vacated original path before trash deletion finishes.
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'replacement'], repoPath)
    await writeFile(join(worktreePath, 'replacement.txt'), 'keep me\n')
  }
  try {
    const accepted: GitWorktreeInfo = {
      path: worktreePath,
      branch: 'refs/heads/feature',
      head: '',
      isMainWorktree: false,
      isBare: false
    }
    const gateFinishArgs: boolean[] = []
    const outcome = await finishRuntimeLocalWorktreeRemoval(
      {
        repo: { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 },
        target: { id: 'repo::checkout' },
        removedPushTarget: undefined,
        store: testRuntimeStore(repoPath),
        localOptions: {},
        force: true,
        deleteBranch: false,
        closeWatchers: async () => {},
        preserveBranchHead: (value) => value ?? {},
        finishRemoval: async () => {
          purged = true
        }
      },
      accepted,
      {
        finish: async (removed: boolean) => {
          gateFinishArgs.push(removed)
        }
      },
      undefined,
      () => assertCheckoutNotReplaced({ worktreePath, gitdir }),
      { expectedMarker: gitdir }
    )

    expect(recordedTrashPath).toBeTruthy()
    expect(existsSync(recordedTrashPath!)).toBe(false)
    expect(existsSync(join(worktreePath, 'replacement.txt'))).toBe(true)
    expect(purged).toBe(false)
    expect(outcome.notifyRemoved).toBe(false)
    expect(outcome.result).toEqual({ replacementCheckoutAtPath: true })
    expect(gateFinishArgs).toEqual([false])
  } finally {
    onTrashRecorded = undefined
  }
})

it('omits preservedBranch while keeping the branch in Git when a replacement checkout appears during recovery', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await writeFile(join(worktreePath, 'unmerged.txt'), 'unmerged work\n')
  await git(['add', '-A'], worktreePath)
  await git(['commit', '-qm', 'unmerged commit'], worktreePath)
  const featureHead = (
    await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
  ).stdout.trim()
  const savedGitFile = await import('node:fs/promises').then((fs) =>
    fs.readFile(join(worktreePath, '.git'), 'utf8')
  )
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, '.git'), savedGitFile)
  await writeFile(join(worktreePath, 'old.txt'), 'old\n')
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)

  let purged = false
  removeWorktreeFailure = new Error('Directory not empty')
  onTrashRecorded = async () => {
    await git(['worktree', 'add', '-q', worktreePath, '-b', 'replacement'], repoPath)
    await writeFile(join(worktreePath, 'replacement.txt'), 'keep me\n')
  }
  try {
    const accepted: GitWorktreeInfo = {
      path: worktreePath,
      branch: 'refs/heads/feature',
      head: featureHead,
      isMainWorktree: false,
      isBare: false
    }
    const gateFinishArgs: boolean[] = []
    const outcome = await finishRuntimeLocalWorktreeRemoval(
      {
        repo: { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 },
        target: { id: 'repo::checkout' },
        removedPushTarget: undefined,
        store: testRuntimeStore(repoPath),
        localOptions: {},
        force: true,
        deleteBranch: true,
        closeWatchers: async () => {},
        preserveBranchHead: (value) => value ?? {},
        finishRemoval: async () => {
          purged = true
        }
      },
      accepted,
      {
        finish: async (removed: boolean) => {
          gateFinishArgs.push(removed)
        }
      },
      undefined,
      () => assertCheckoutNotReplaced({ worktreePath, gitdir }),
      { expectedMarker: gitdir }
    )

    expect(purged).toBe(false)
    expect(outcome.notifyRemoved).toBe(false)
    expect(outcome.result).toEqual({ replacementCheckoutAtPath: true })
    expect(gateFinishArgs).toEqual([false])
    expect(outcome.result.preservedBranch).toBeUndefined()
    const retainedHead = (
      await execFileAsync('git', ['rev-parse', '--verify', 'refs/heads/feature'], { cwd: repoPath })
    ).stdout.trim()
    expect(retainedHead).toBe(featureHead)
    expect(existsSync(join(worktreePath, 'replacement.txt'))).toBe(true)
  } finally {
    removeWorktreeFailure = undefined
    onTrashRecorded = undefined
  }
})
