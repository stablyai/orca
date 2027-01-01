// Interrupted removal must preserve changed checkouts and unconfirmed host records.
import { execFile } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FinderCleanupIdentityRefusal } from '../../../filesystem/host-tree-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { GitWorktreeInfo } from '#shared/worktree/types'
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

it('finishes an interrupted forced removal on startup, but keeps an edit made since the request', async () => {
  const repoPath = join(scratchDir, 'repo')
  await initRepo(repoPath)
  await writeFile(join(repoPath, 'other.txt'), 'other\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'other'], repoPath)
  const interruptedRemoval = async (name: string, isOldRequest: boolean) => {
    const worktreePath = join(scratchDir, name)
    await git(['worktree', 'add', '-q', '-b', name, worktreePath], repoPath)
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
    const file = join(worktreePath, 'seed.txt')
    await writeFile(file, 'edited\n')
    await writeFile(join(worktreePath, 'draft.txt'), 'untracked\n')
    const nested = join(worktreePath, 'nested')
    await initRepo(nested)
    await writeFile(join(nested, 'draft.txt'), 'untracked\n')
    const { ctimeMs } = await lstat(join(nested, 'draft.txt'))
    await unlink(join(worktreePath, 'other.txt'))
    const { host, purged } = removalHost(repoPath)
    const record = {
      worktreeId: `repo::${name}`,
      repoId: 'repo',
      repoPath,
      worktreePath,
      gitdir: await readCheckoutMarkerIdentity(worktreePath),
      branch: name,
      head: stdout.trim(),
      force: true,
      deleteBranch: false,
      requestedAt: isOldRequest ? FIXED_TIMESTAMP : ctimeMs
    }
    const run = (mode: 'startup' | 'retry') =>
      interruptedLocalWorktreeRemovalJob(record, host, mode).run(new AbortController().signal)
    const afterRequest = new Date(record.requestedAt + 60_000)
    return { worktreePath, file, nested, afterRequest, purged, run }
  }

  const discarded = await interruptedRemoval('discarded', false)
  // Deleting a file in the nested repository updates only its folder.
  await utimes(discarded.nested, discarded.afterRequest, discarded.afterRequest)
  await discarded.run('startup')
  expect(existsSync(discarded.worktreePath)).toBe(false)

  const nestedEdit = await interruptedRemoval('nested-edit', false)
  const nestedFile = join(nestedEdit.nested, 'draft.txt')
  await utimes(nestedFile, nestedEdit.afterRequest, nestedEdit.afterRequest)
  await expect(nestedEdit.run('startup')).rejects.toThrow('uncommitted or untracked changes')
  expect(existsSync(nestedFile)).toBe(true)

  const edited = await interruptedRemoval('edited', true)
  await expect(edited.run('startup')).rejects.toThrow('uncommitted or untracked changes')
  expect(await readFile(edited.file, 'utf8')).toBe('edited\n')
  expect(edited.purged()).toBe(false)
  await edited.run('retry')
  expect(existsSync(edited.worktreePath)).toBe(false)
})

it.each(['--assume-unchanged', '--skip-worktree'])(
  'keeps newer edits hidden by Git %s',
  async (flag) => {
    const { assertCheckoutUneditedSince } =
      await import('../../../git/worktrees/removal/changes-since-removal-request')
    await initRepo(scratchDir)
    await git(['update-index', flag, 'seed.txt'], scratchDir)
    const file = join(scratchDir, 'seed.txt')
    await writeFile(file, 'edited\n')
    const { ctimeMs, mtimeMs } = await lstat(file)
    const requestedAt = Math.max(ctimeMs, mtimeMs)
    await assertCheckoutUneditedSince(scratchDir, requestedAt, {})
    const later = new Date(requestedAt + 60_000)
    await utimes(file, later, later)
    await expect(assertCheckoutUneditedSince(scratchDir, requestedAt, {})).rejects.toThrow(
      'uncommitted or untracked changes'
    )
    await unlink(file)
    await assertCheckoutUneditedSince(scratchDir, requestedAt, {})
  }
)

it('keeps a companion edited while the primary checkout is removed', async () => {
  const repoPath = join(scratchDir, 'repo')
  const taskFolderRoot = join(scratchDir, 'task')
  const worktreePath = join(taskFolderRoot, 'primary')
  const checkoutPath = join(taskFolderRoot, 'companion')
  await initRepo(repoPath)
  await git(['worktree', 'add', '-q', '-b', 'feature', worktreePath], repoPath)
  await git(['worktree', 'add', '-q', '-b', 'companion', checkoutPath], repoPath)
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath })
  const { dev, ino } = await lstat(join(checkoutPath, '.git'))
  const file = join(checkoutPath, 'seed.txt')
  const { host, purged } = removalHost(repoPath)
  Object.assign(host.store, {
    getWorktreeMetaForHost: () => ({
      taskFolderRoot,
      taskFolderMembers: [
        {
          memberId: 'companion',
          displayName: 'companion',
          kind: 'git',
          sourcePath: repoPath,
          checkoutPath,
          relativePath: 'companion',
          gitMarkerInode: `${dev}:${ino}`,
          gitMarkerIdentityOrigin: 'creation'
        }
      ]
    })
  })
  host.preservedBranchCleanup.preserveHead = (value) => {
    writeFileSync(file, 'late edit\n')
    return value ?? {}
  }
  const job = interruptedLocalWorktreeRemovalJob(
    {
      worktreeId: 'feature',
      repoId: 'repo',
      repoPath,
      worktreePath,
      gitdir: await readCheckoutMarkerIdentity(worktreePath),
      branch: 'feature',
      head: stdout.trim(),
      force: true,
      deleteBranch: false,
      requestedAt: FIXED_TIMESTAMP
    },
    host,
    'startup'
  )
  await expect(job.run(new AbortController().signal)).rejects.toThrow(
    'uncommitted or untracked changes'
  )
  expect(existsSync(worktreePath)).toBe(false)
  expect(await readFile(file, 'utf8')).toBe('late edit\n')
  expect(purged()).toBe(false)
})

it('tolerates a vanished folder during traversal', async () => {
  const { leftoverChangedSince } =
    await import('../../../git/worktrees/removal/changes-since-removal-request')
  expect(await leftoverChangedSince(join(scratchDir, 'gone'), FIXED_TIMESTAMP, undefined)).toBe(
    false
  )
})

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
