// Real filesystem and Git tests for write-ahead trash claims, sweep exclusion, and recovery verification.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  readCheckoutMarkerIdentity,
  readCheckoutRootState
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type * as WorktreeRemovalGitdirIdentity from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import type * as SidecarSnapshotFile from '../../../filesystem/sidecar-snapshot-file'
import type * as HostTreeRemoval from '../../../filesystem/host-tree-removal'
import { loadWorktreeRemovalRecords } from '../../../workspaces/removal/worktree-background-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  isOwnedWorktreeTrashPath,
  isProtectedWorktreeTrashPath,
  pendingWorktreeRemovals,
  persistWorktreeRemovalRecords,
  recordedWorktreeRemovals,
  setWorktreeRemovalRecordsDirectory,
  tryClaimWorktreeTrashPath
} from '../../../workspaces/removal/worktree-removal-table'
import {
  readWorktreeRemovalRecords,
  writeWorktreeRemovalRecords,
  type WorktreeRemovalRecord
} from '../../../workspaces/removal/worktree-removal-records'
import {
  claimWorktreeTrashPath,
  createWorktreeTrashClaim,
  protectWorktreeTrashPath,
  WorktreeTrashClaimError
} from '../../../workspaces/removal/worktree-trash-claim'
import {
  renameDirectoryToWorktreeTrash,
  sweepStaleWorktreeTrash
} from '../../../workspaces/removal/worktree-trash'
import { interruptedLocalWorktreeRemovalJob } from './runtime-interrupted-local-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

const FIXED_TIMESTAMP = 1_700_000_000_000

let onBeforeTrashVerify: ((trashPath: string) => Promise<void>) | undefined
let onWriteSidecar: ((file: string) => Promise<void>) | undefined
let sidecarWriteCount = 0
let hostTreeRemovalPaths: string[] = []

vi.mock('../../../filesystem/sidecar-snapshot-file', async (importOriginal) => {
  const actual = await importOriginal<typeof SidecarSnapshotFile>()
  return {
    ...actual,
    writeSidecarSnapshot: async (file: string, payload: unknown) => {
      sidecarWriteCount += 1
      await onWriteSidecar?.(file)
      return actual.writeSidecarSnapshot(file, payload)
    }
  }
})

vi.mock('../../../filesystem/host-tree-removal', async (importOriginal) => {
  const actual = await importOriginal<typeof HostTreeRemoval>()
  return {
    ...actual,
    removeHostTree: async (targetPath: string, options?: { signal?: AbortSignal }) => {
      hostTreeRemovalPaths.push(targetPath)
      return actual.removeHostTree(targetPath, options)
    }
  }
})

vi.mock('../../../workspaces/removal/worktree-removal-gitdir-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeRemovalGitdirIdentity>()
  return {
    ...actual,
    readCheckoutMarkerState: async (
      worktreePath: string,
      options?: Parameters<typeof actual.readCheckoutMarkerState>[1]
    ) => {
      if (/[/\\]\.orca-trash-[0-9a-f-]{36}$/i.test(worktreePath)) {
        await onBeforeTrashVerify?.(worktreePath)
      }
      return actual.readCheckoutMarkerState(worktreePath, options)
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

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-trash-recovery-')))
})

afterEach(async () => {
  onBeforeTrashVerify = undefined
  onWriteSidecar = undefined
  sidecarWriteCount = 0
  hostTreeRemovalPaths = []
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

it('leaves an unrecorded sibling .orca-trash-* folder while keeping live worktrees', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const liveWorktree = join(workspaceRoot, 'live-wt')
  const crashedTrash = join(workspaceRoot, '.orca-trash-11111111-2222-3333-4444-555555555555')
  await mkdir(liveWorktree, { recursive: true })
  await writeFile(join(liveWorktree, 'keep.txt'), 'live\n')
  await mkdir(join(crashedTrash, 'nested'), { recursive: true })
  await writeFile(join(crashedTrash, 'nested', 'stale.txt'), 'stale\n')

  const result = await sweepStaleWorktreeTrash([workspaceRoot], {
    isOwned: isOwnedWorktreeTrashPath,
    isProtected: isProtectedWorktreeTrashPath,
    tryClaim: tryClaimWorktreeTrashPath
  })

  expect(result.removed).toBe(0)
  expect(existsSync(crashedTrash)).toBe(true)
  expect(existsSync(join(liveWorktree, 'keep.txt'))).toBe(true)
})

it('does not sweep between claim and rename or between rename and verification', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await writeFile(join(worktreePath, 'keep.txt'), 'keep\n')
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  expect(rootState.kind).toBe('directory')
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined

  const worktreeId = 'repo::checkout'
  const record: WorktreeRemovalRecord = {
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
  setWorktreeRemovalRecordsDirectory(recordsDir)
  pendingWorktreeRemovals.set(worktreeId, record)
  recordedWorktreeRemovals.add(record)
  const trashClaim = createWorktreeTrashClaim(worktreeId)

  let sweptBetweenClaimAndRename = false
  let sweptBetweenRenameAndVerify = false
  onBeforeTrashVerify = async (trashPath) => {
    const result = await sweepStaleWorktreeTrash([workspaceRoot], {
      isOwned: isOwnedWorktreeTrashPath,
      isProtected: isProtectedWorktreeTrashPath,
      tryClaim: tryClaimWorktreeTrashPath
    })
    expect(result.removed).toBe(0)
    expect(existsSync(trashPath)).toBe(true)
    expect(existsSync(join(trashPath, 'keep.txt'))).toBe(true)
    sweptBetweenRenameAndVerify = true
  }

  const trashPath = await renameDirectoryToWorktreeTrash(worktreePath, {
    expectedRoot,
    expectedMarker: gitdir,
    onBeforeRename: async (path, identity) => {
      await trashClaim.onBeforeRename(path, identity)
      const result = await sweepStaleWorktreeTrash([workspaceRoot], {
        isOwned: isOwnedWorktreeTrashPath,
        isProtected: isProtectedWorktreeTrashPath,
        tryClaim: tryClaimWorktreeTrashPath
      })
      expect(result.removed).toBe(0)
      expect(existsSync(worktreePath)).toBe(true)
      sweptBetweenClaimAndRename = true
    },
    onRenameFailed: trashClaim.onRenameFailed,
    onRollbackFailed: trashClaim.onRollbackFailed
  })

  expect(sweptBetweenClaimAndRename).toBe(true)
  expect(sweptBetweenRenameAndVerify).toBe(true)
  expect(trashPath).toBeTruthy()
  expect(existsSync(trashPath!)).toBe(true)
})

it('keeps the workspace and its metadata on restart after claim but before rename', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await writeFile(join(worktreePath, 'keep.txt'), 'keep me\n')
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined
  const claimedTrashPath = join(workspaceRoot, '.orca-trash-11111111-2222-4333-8444-555555555555')

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::crash-before-rename',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath: claimedTrashPath,
    trashIdentity: { expectedRoot, expectedMarker: gitdir },
    branch: 'feature',
    head: '',
    gitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  let purged = false
  let notified = false
  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  const job = interruptedLocalWorktreeRemovalJob(loaded, {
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
  })

  await expect(job.run(new AbortController().signal)).rejects.toThrow(
    'interrupted before moving the workspace to trash'
  )
  expect(existsSync(worktreePath)).toBe(true)
  expect(existsSync(join(worktreePath, 'keep.txt'))).toBe(true)
  expect(purged).toBe(false)
  expect(notified).toBe(false)
})

it('refuses deletion and durably protects the record when restart finds a replacement in trash', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const originalGitdir = await readCheckoutMarkerIdentity(worktreePath)
  const originalRootState = await readCheckoutRootState(worktreePath)
  const expectedRoot =
    originalRootState.kind === 'directory' ? originalRootState.identity : undefined

  const trashPath = join(workspaceRoot, '.orca-trash-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')
  await mkdir(trashPath, { recursive: true })
  await writeFile(join(trashPath, 'replacement.txt'), 'precious user data\n')

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::replacement-in-trash',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath,
    trashIdentity: { expectedRoot, expectedMarker: originalGitdir },
    branch: 'feature',
    head: '',
    gitdir: originalGitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  let purged = false
  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  const job = interruptedLocalWorktreeRemovalJob(loaded, {
    store: testRuntimeStore(repoPath),
    acquireWatcherRemoval: async () => ({ finish: async () => {} }),
    closeWatchers: async () => {},
    preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
    purge: () => {
      purged = true
    },
    onRemoved: () => {},
    publish: () => {}
  })

  await expect(job.run(new AbortController().signal)).rejects.toThrow(
    'A different checkout is now at'
  )
  expect(existsSync(trashPath)).toBe(true)
  expect(existsSync(join(trashPath, 'replacement.txt'))).toBe(true)
  expect(purged).toBe(false)
  expect(isProtectedWorktreeTrashPath(trashPath)).toBe(true)
  const persisted = await readWorktreeRemovalRecords(recordsDir)
  expect(persisted[0]?.trashProtected).toBe(true)
  expect(persisted[0]?.failure).toBeDefined()
})

it('aborts before rename when the durable claim write hits ENOSPC', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  await writeFile(join(worktreePath, 'keep.txt'), 'keep me\n')
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined

  const worktreeId = 'repo::enospc'
  const record: WorktreeRemovalRecord = {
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
  setWorktreeRemovalRecordsDirectory(recordsDir)
  pendingWorktreeRemovals.set(worktreeId, record)
  recordedWorktreeRemovals.add(record)

  onWriteSidecar = async () => {
    const enospc = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    throw enospc
  }

  const trashClaim = createWorktreeTrashClaim(worktreeId)
  await expect(
    renameDirectoryToWorktreeTrash(worktreePath, {
      expectedRoot,
      expectedMarker: gitdir,
      ...trashClaim
    })
  ).rejects.toThrow(WorktreeTrashClaimError)

  expect(existsSync(worktreePath)).toBe(true)
  expect(existsSync(join(worktreePath, 'keep.txt'))).toBe(true)
  const siblings = await readdir(workspaceRoot)
  expect(siblings.filter((name) => name.startsWith('.orca-trash-'))).toEqual([])
  expect(record.trashPath).toBeUndefined()
})

it('writes exactly one journal snapshot per successful rename and skips unchanged claims', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined

  const worktreeId = 'repo::one-snapshot'
  const record: WorktreeRemovalRecord = {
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
  setWorktreeRemovalRecordsDirectory(recordsDir)
  pendingWorktreeRemovals.set(worktreeId, record)
  recordedWorktreeRemovals.add(record)

  sidecarWriteCount = 0
  const trashClaim = createWorktreeTrashClaim(worktreeId)
  const trashPath = await renameDirectoryToWorktreeTrash(worktreePath, {
    expectedRoot,
    expectedMarker: gitdir,
    ...trashClaim
  })
  expect(trashPath).toBeTruthy()
  await trashClaim.onTrashed(trashPath!)

  expect(sidecarWriteCount).toBe(1)

  // Calling claim again with the exact same path and identity must not persist.
  await claimWorktreeTrashPath(worktreeId, trashPath!, {
    expectedRoot,
    expectedMarker: gitdir
  })
  expect(sidecarWriteCount).toBe(1)
})

it('ensures recovery and the startup sweep never both delete the same recorded trash path', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined

  const trashPath = join(workspaceRoot, '.orca-trash-11111111-2222-4333-8444-555555555555')
  await rename(worktreePath, trashPath)

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::single-delete-owner',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath,
    trashIdentity: { expectedRoot, expectedMarker: gitdir },
    branch: 'feature',
    head: '',
    gitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  expect(tryClaimWorktreeTrashPath(trashPath)).toBeNull()
  hostTreeRemovalPaths = []
  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  const job = interruptedLocalWorktreeRemovalJob(loaded, {
    store: testRuntimeStore(repoPath),
    acquireWatcherRemoval: async () => ({ finish: async () => {} }),
    closeWatchers: async () => {},
    preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
    purge: () => {},
    onRemoved: () => {},
    publish: () => {}
  })

  const [sweep] = await Promise.all([
    sweepStaleWorktreeTrash([workspaceRoot], {
      isOwned: isOwnedWorktreeTrashPath,
      isProtected: isProtectedWorktreeTrashPath,
      tryClaim: tryClaimWorktreeTrashPath
    }),
    job.run(new AbortController().signal)
  ])

  expect(sweep.removed).toBe(0)
  expect(hostTreeRemovalPaths.filter((p) => p === trashPath)).toHaveLength(1)
  expect(existsSync(trashPath)).toBe(false)
})

it('coalesces concurrent durable trash claims into a single journal write', async () => {
  const recordsDir = join(scratchDir, 'records')
  await mkdir(recordsDir, { recursive: true })
  setWorktreeRemovalRecordsDirectory(recordsDir)

  const count = 12
  const claims: Promise<void>[] = []
  sidecarWriteCount = 0
  for (let i = 0; i < count; i += 1) {
    const worktreeId = `repo::wt-${i}`
    const record: WorktreeRemovalRecord = {
      worktreeId,
      repoId: 'repo',
      repoPath: join(scratchDir, 'repo'),
      worktreePath: join(scratchDir, 'workspaces', `wt-${i}`),
      branch: `branch-${i}`,
      head: '',
      deleteBranch: false,
      force: true,
      requestedAt: FIXED_TIMESTAMP + i
    }
    pendingWorktreeRemovals.set(worktreeId, record)
    recordedWorktreeRemovals.add(record)
    const trashPath = join(
      scratchDir,
      'workspaces',
      `.orca-trash-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    )
    claims.push(claimWorktreeTrashPath(worktreeId, trashPath, { expectedMarker: `marker#${i}` }))
  }

  await Promise.all(claims)
  expect(sidecarWriteCount).toBe(1)
  const persisted = await readWorktreeRemovalRecords(recordsDir)
  expect(persisted).toHaveLength(count)
})

it('refuses deletion when a replacement is swapped into trash during watcher teardown', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined

  const trashPath = join(workspaceRoot, '.orca-trash-22222222-2222-4222-8222-222222222222')
  await rename(worktreePath, trashPath)

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::swap-during-teardown',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath,
    trashIdentity: { expectedRoot, expectedMarker: gitdir },
    branch: 'feature',
    head: '',
    gitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  const job = interruptedLocalWorktreeRemovalJob(loaded, {
    store: testRuntimeStore(repoPath),
    acquireWatcherRemoval: async () => {
      await rm(trashPath, { recursive: true, force: true })
      await mkdir(trashPath, { recursive: true })
      await writeFile(join(trashPath, 'replacement.txt'), 'keep me\n')
      return { finish: async () => {} }
    },
    closeWatchers: async () => {},
    preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
    purge: () => {},
    onRemoved: () => {},
    publish: () => {}
  })

  await expect(job.run(new AbortController().signal)).rejects.toThrow(
    'A different checkout is now at'
  )
  expect(existsSync(join(trashPath, 'replacement.txt'))).toBe(true)
  expect(isProtectedWorktreeTrashPath(trashPath)).toBe(true)
})

it('finishes deleting legitimate trash whose .git was already removed by an interrupted partial delete', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined

  const trashPath = join(workspaceRoot, '.orca-trash-33333333-3333-4333-8333-333333333333')
  await rename(worktreePath, trashPath)
  await rm(join(trashPath, '.git'), { force: true })
  await writeFile(join(trashPath, 'leftover.txt'), 'remaining file\n')

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::partial-delete',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath,
    trashIdentity: { expectedRoot, expectedMarker: gitdir },
    branch: 'feature',
    head: '',
    gitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  const job = interruptedLocalWorktreeRemovalJob(loaded, {
    store: testRuntimeStore(repoPath),
    acquireWatcherRemoval: async () => ({ finish: async () => {} }),
    closeWatchers: async () => {},
    preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
    purge: () => {},
    onRemoved: () => {},
    publish: () => {}
  })

  await job.run(new AbortController().signal)
  expect(existsSync(trashPath)).toBe(false)
})

it('allows cleanup to finish when a protected trash folder has been manually removed', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  const missingTrashPath = join(workspaceRoot, '.orca-trash-44444444-4444-4444-8444-444444444444')

  let purged = false
  const job = interruptedLocalWorktreeRemovalJob(
    {
      worktreeId: 'repo::manually-removed-protected',
      repoId: 'repo',
      repoPath,
      worktreePath,
      trashPath: missingTrashPath,
      trashProtected: true,
      branch: 'feature',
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
      onRemoved: () => {},
      publish: () => {}
    }
  )

  await job.run(new AbortController().signal)
  expect(purged).toBe(true)
})

it('preserves protection and failure across a concurrent flush before settlement and propagates ENOSPC', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await mkdir(recordsDir, { recursive: true })
  const trashPath = join(workspaceRoot, '.orca-trash-55555555-5555-4555-8555-555555555555')

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::protect-flush',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath,
    trashIdentity: { expectedMarker: 'orig#1' },
    branch: 'feature',
    head: '',
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  await protectWorktreeTrashPath(loaded.worktreeId, trashPath, loaded)
  // A concurrent flush before settlement must still serialize both trashProtected and failure from the live record.
  await persistWorktreeRemovalRecords()
  const persisted = await readWorktreeRemovalRecords(recordsDir)
  expect(persisted[0]?.trashProtected).toBe(true)
  expect(persisted[0]?.failure).toBeDefined()

  // Protection write must propagate ENOSPC rather than swallowing it.
  const trashPath2 = join(workspaceRoot, '.orca-trash-66666666-6666-4666-8666-666666666666')
  onWriteSidecar = async () => {
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  }
  await expect(protectWorktreeTrashPath(loaded.worktreeId, trashPath2, loaded)).rejects.toThrow(
    'ENOSPC'
  )
})

it('keeps trashPath on the live pending record across a concurrent flush before pre-rename abort settles', async () => {
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(workspaceRoot, 'checkout')
  await initRepo(repoPath)
  await mkdir(recordsDir, { recursive: true })
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  const rootState = await readCheckoutRootState(worktreePath)
  const expectedRoot = rootState.kind === 'directory' ? rootState.identity : undefined
  const claimedTrashPath = join(workspaceRoot, '.orca-trash-77777777-7777-4777-8777-777777777777')

  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::pre-rename-flush',
    repoId: 'repo',
    repoPath,
    worktreePath,
    trashPath: claimedTrashPath,
    trashIdentity: { expectedRoot, expectedMarker: gitdir },
    branch: 'feature',
    head: '',
    gitdir,
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  await loadWorktreeRemovalRecords(recordsDir)

  const loaded = pendingWorktreeRemovals.get(record.worktreeId)!
  const job = interruptedLocalWorktreeRemovalJob(loaded, {
    store: testRuntimeStore(repoPath),
    acquireWatcherRemoval: async () => ({ finish: async () => {} }),
    closeWatchers: async () => {},
    preservedBranchCleanup: { preserveHead: (v) => v ?? {}, remember: () => {} },
    purge: () => {},
    onRemoved: () => {},
    publish: () => {}
  })

  await expect(job.run(new AbortController().signal)).rejects.toThrow(
    'interrupted before moving the workspace to trash'
  )
  // Before settlement runs, the live pending record must still carry trashPath so a concurrent flush preserves it.
  await persistWorktreeRemovalRecords()
  const persisted = await readWorktreeRemovalRecords(recordsDir)
  expect(persisted[0]?.trashPath).toBe(claimedTrashPath)
  expect(loaded.trashPath).toBe(claimedTrashPath)
})
