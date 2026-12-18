// Interrupted removal must preserve changed checkouts and unconfirmed host records.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { keptCheckoutCertainty } from '../../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type * as GitExecFile from '../../../git/command-runner/git-exec-file'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import {
  assertCheckoutNotReplaced,
  CheckoutIdentityRefusal
} from '../../../workspaces/removal/worktree-removal-leftover'
import {
  drainBackgroundWorktreeRemovals,
  loadWorktreeRemovalRecords,
  resumeInterruptedWorktreeRemovals,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  readWorktreeRemovalRecords,
  writeWorktreeRemovalRecords,
  type WorktreeRemovalRecord
} from '../../../workspaces/removal/worktree-removal-records'
import { interruptedLocalWorktreeRemovalJob } from './runtime-interrupted-local-worktree-removal'
import { finishRuntimeLocalWorktreeRemoval } from './runtime-local-worktree-removal-finish'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

/** The certified post-trash listing (`worktree list -z`) only; every other Git call is real. */
let certifiedListing: (() => Promise<{ stdout: Buffer }>) | undefined
vi.mock('../../../git/command-runner/git-exec-file', async (importOriginal) => {
  const actual = await importOriginal<typeof GitExecFile>()
  return {
    ...actual,
    gitExecFileAsyncBuffer: (...args: Parameters<typeof actual.gitExecFileAsyncBuffer>) =>
      certifiedListing && args[0].includes('-z')
        ? certifiedListing()
        : actual.gitExecFileAsyncBuffer(...args)
  }
})

type InterruptedWorktreeRemovalHost = Parameters<typeof interruptedLocalWorktreeRemovalJob>[1]

const FIXED_TIMESTAMP = 1_700_000_000_000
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test store only serves repo/meta/settings lookups used by local removal.
  return Object.assign({} as RuntimeStore, {
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta: () => undefined,
    getSettings: () => ({})
  })
}

function failingListing(): Promise<{ stdout: Buffer }> {
  return Promise.reject(new Error('git worktree list failed'))
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'topo-removal-unconfirmed-')))
})

afterEach(async () => {
  certifiedListing = undefined
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

/** A trashed checkout with a recorded trashPath, journaled as an interrupted removal. */
async function interruptedTrashedRemoval(): Promise<{
  record: WorktreeRemovalRecord
  recordsDir: string
  host: InterruptedWorktreeRemovalHost
  purged: () => boolean
  removedEmitted: () => boolean
}> {
  const repoPath = join(scratchDir, 'repo')
  const workspaceRoot = join(scratchDir, 'workspaces')
  const recordsDir = join(scratchDir, 'records')
  await initRepo(repoPath)
  const trashPath = join(workspaceRoot, '.topo-trash-22222222-3333-4444-8555-666666666666')
  await mkdir(trashPath, { recursive: true })
  await writeFile(join(trashPath, 'old.txt'), 'old\n')
  const record: WorktreeRemovalRecord = {
    worktreeId: 'repo::checkout',
    repoId: 'repo',
    repoPath,
    worktreePath: join(workspaceRoot, 'checkout'),
    trashPath,
    branch: 'feature',
    head: '',
    deleteBranch: false,
    force: true,
    requestedAt: FIXED_TIMESTAMP
  }
  await mkdir(recordsDir, { recursive: true })
  await writeWorktreeRemovalRecords(recordsDir, () => [record])
  return { record, recordsDir, ...removalHost(repoPath) }
}

function removalHost(repoPath: string) {
  let purged = false
  let removedEmitted = false
  const host: InterruptedWorktreeRemovalHost = {
    store: testRuntimeStore(repoPath),
    acquireWatcherRemoval: async () => ({ finish: async () => {} }),
    closeWatchers: async () => {},
    preservedBranchCleanup: { preserveHead: (value) => value ?? {}, remember: () => {} },
    purge: () => {
      purged = true
    },
    onRemoved: () => {
      removedEmitted = true
    },
    publish: () => {}
  }
  return { host, purged: () => purged, removedEmitted: () => removedEmitted }
}

it('keeps a checkout committed while an interrupted removal waits for watchers', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', '-b', 'feature', worktreePath], repoPath)
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
  const file = join(worktreePath, 'seed.txt')
  const { host } = removalHost(repoPath)
  host.acquireWatcherRemoval = async () => {
    await writeFile(file, 'new work\n')
    await git(['commit', '-qam', 'new work'], worktreePath)
    return { finish: async () => {} }
  }
  const job = interruptedLocalWorktreeRemovalJob(
    {
      worktreeId: 'repo::feature',
      repoId: 'repo',
      repoPath,
      worktreePath,
      gitdir: await readCheckoutMarkerIdentity(worktreePath),
      branch: 'feature',
      head: stdout.trim(),
      force: false,
      deleteBranch: false,
      requestedAt: FIXED_TIMESTAMP
    },
    host,
    'startup'
  )
  await expect(job.run(new AbortController().signal)).rejects.toThrow(CheckoutIdentityRefusal)
  expect(await readFile(file, 'utf8')).toBe('new work\n')
})

it('keeps records unconfirmed when Git cannot be read after a runtime orphan cleanup trashes the checkout', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const savedGitFile = await readFile(join(worktreePath, '.git'), 'utf8')
  // Git no longer lists the checkout, but its folder and marker remain, so Topo trashes it as an orphan.
  await git(['worktree', 'remove', '--force', worktreePath], repoPath)
  await mkdir(worktreePath, { recursive: true })
  await writeFile(join(worktreePath, '.git'), savedGitFile)
  const gitdir = await readCheckoutMarkerIdentity(worktreePath)
  certifiedListing = failingListing

  let purged = false
  const gateFinishArgs: boolean[] = []
  const accepted: GitWorktreeInfo = {
    path: worktreePath,
    branch: 'refs/heads/feature',
    head: '',
    isMainWorktree: false,
    isBare: false
  }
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

  expect(existsSync(worktreePath)).toBe(false)
  expect(purged).toBe(false)
  expect(outcome.notifyRemoved).toBe(false)
  expect(outcome.result).toEqual({
    replacementCheckoutAtPath: true,
    replacementCheckoutUnconfirmed: true
  })
  expect(gateFinishArgs).toEqual([false])
})

it('settles a resumed interrupted removal kept and unconfirmed when Git cannot be read', async () => {
  const removal = await interruptedTrashedRemoval()
  certifiedListing = failingListing
  await loadWorktreeRemovalRecords(removal.recordsDir)

  let result: Awaited<ReturnType<ReturnType<typeof interruptedLocalWorktreeRemovalJob>['run']>> = {}
  resumeInterruptedWorktreeRemovals((record) => {
    const job = interruptedLocalWorktreeRemovalJob(record, removal.host)
    return {
      ...job,
      run: async (signal) => {
        result = await job.run(signal)
        return result
      }
    }
  })
  await waitForPendingWorktreeRemoval(removal.record.worktreeId)
  // Settlement resolves before the journal write; draining also flushes it.
  await drainBackgroundWorktreeRemovals()

  expect(keptCheckoutCertainty(result)).toBe('unconfirmed')
  expect(removal.purged()).toBe(false)
  expect(removal.removedEmitted()).toBe(false)
  // The kept job settled rather than failing, so nothing is left to resume.
  expect(pendingWorktreeRemovals.has(removal.record.worktreeId)).toBe(false)
  expect(failedWorktreeRemovals.has(removal.record.worktreeId)).toBe(false)
  expect(await readWorktreeRemovalRecords(removal.recordsDir)).toEqual([])
})

it('settles an interrupted removal kept and unconfirmed when quit aborts the Git check', async () => {
  const removal = await interruptedTrashedRemoval()
  let reached!: () => void
  const listingStarted = new Promise<void>((resolve) => {
    reached = resolve
  })
  certifiedListing = () => {
    reached()
    return new Promise(() => {})
  }
  const stop = new AbortController()

  const run = interruptedLocalWorktreeRemovalJob(removal.record, removal.host).run(stop.signal)
  await listingStarted
  stop.abort()

  expect(await run).toEqual({
    replacementCheckoutAtPath: true,
    replacementCheckoutUnconfirmed: true
  })
  expect(removal.purged()).toBe(false)
  expect(removal.removedEmitted()).toBe(false)
})
