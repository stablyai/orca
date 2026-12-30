// Interrupted removal must preserve changed checkouts and unconfirmed host records.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FinderCleanupIdentityRefusal } from '../../../filesystem/host-tree-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type * as GitExecFile from '../../../git/command-runner/git-exec-file'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import {
  assertCheckoutNotReplaced,
  CheckoutIdentityRefusal
} from '../../../workspaces/removal/worktree-removal-leftover'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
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
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-removal-unconfirmed-')))
})

afterEach(async () => {
  certifiedListing = undefined
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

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

// Real Git starts many processes here, which is slow on Windows runners.
it(
  'finishes an interrupted unforced removal on startup, but keeps an edit made since',
  { timeout: 60_000 },
  async () => {
    const repoPath = join(scratchDir, 'repo')
    await initRepo(repoPath)
    await writeFile(join(repoPath, 'other.txt'), 'other\n')
    await git(['add', '-A'], repoPath)
    await git(['commit', '-qm', 'other'], repoPath)
    const resumeHalfDeleted = async (name: string, edit?: string) => {
      const worktreePath = join(scratchDir, name)
      await git(['worktree', 'add', '-q', '-b', name, worktreePath], repoPath)
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
      await unlink(join(worktreePath, 'other.txt'))
      if (edit) {
        await writeFile(join(worktreePath, 'seed.txt'), edit)
      }
      const job = interruptedLocalWorktreeRemovalJob(
        {
          worktreeId: `repo::${name}`,
          repoId: 'repo',
          repoPath,
          worktreePath,
          gitdir: await readCheckoutMarkerIdentity(worktreePath),
          branch: name,
          head: stdout.trim(),
          force: false,
          deleteBranch: false,
          requestedAt: FIXED_TIMESTAMP
        },
        removalHost(repoPath).host,
        'startup'
      )
      return { worktreePath, run: job.run(new AbortController().signal) }
    }

    const clean = await resumeHalfDeleted('clean')
    await clean.run
    expect(existsSync(clean.worktreePath)).toBe(false)

    const edited = await resumeHalfDeleted('edited', 'new work\n')
    await expect(edited.run).rejects.toThrow()
    expect(await readFile(join(edited.worktreePath, 'seed.txt'), 'utf8')).toBe('new work\n')
  }
)

it.skipIf(process.platform === 'win32')(
  'removes Finder leftovers only from the original checkout directory',
  async () => {
    const repoPath = join(scratchDir, 'repo')
    const worktreePath = join(scratchDir, 'checkout')
    await initRepo(repoPath)
    await git(['worktree', 'add', '-q', '-b', 'feature', worktreePath], repoPath)
    const gitdir = await readCheckoutMarkerIdentity(worktreePath)
    await git(['worktree', 'remove', worktreePath], repoPath)
    await mkdir(worktreePath)
    const file = join(worktreePath, '.DS_Store')
    await writeFile(file, 'replacement')
    const record = {
      worktreeId: 'repo::feature',
      repoId: 'repo',
      repoPath,
      worktreePath,
      gitdir,
      branch: 'feature',
      head: '',
      force: false,
      deleteBranch: false,
      requestedAt: FIXED_TIMESTAMP
    }
    const { host } = removalHost(repoPath)
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
    try {
      const { ino, birthtimeNs } = await lstat(worktreePath, { bigint: true })
      const reusedInode = `${ino}:${birthtimeNs + 1n}`
      for (const checkoutRootId of [reusedInode, undefined]) {
        const job = interruptedLocalWorktreeRemovalJob(
          { ...record, checkoutRootId },
          host,
          'startup'
        )
        const failure = expect(job.run(new AbortController().signal)).rejects
        await (checkoutRootId
          ? failure.toThrow(FinderCleanupIdentityRefusal)
          : failure.toMatchObject({ code: 'ENOTEMPTY' }))
      }
      expect(await readFile(file, 'utf8')).toBe('replacement')
      await unlink(file)
      const retry = interruptedLocalWorktreeRemovalJob(
        { ...record, checkoutRootId: `${ino + 1n}:${birthtimeNs}` },
        host,
        'retry'
      )
      await expect(retry.run(new AbortController().signal)).rejects.toThrow(
        FinderCleanupIdentityRefusal
      )
      expect(existsSync(worktreePath)).toBe(true)
      if (birthtimeNs > 0n) {
        await writeFile(file, 'Finder')
        const original = interruptedLocalWorktreeRemovalJob(
          { ...record, checkoutRootId: `${ino}:${birthtimeNs}` },
          host,
          'retry'
        )
        await original.run(new AbortController().signal)
        expect(existsSync(worktreePath)).toBe(false)
      }
    } finally {
      vi.unstubAllGlobals()
    }
  }
)

it('keeps records unconfirmed when Git cannot be read after a runtime orphan cleanup trashes the checkout', async () => {
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
  const savedGitFile = await readFile(join(worktreePath, '.git'), 'utf8')
  // Git no longer lists the checkout, but its folder and marker remain, so Orca trashes it as an orphan.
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
