import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { cleanupLocalOrphanedWorktreeDirectory } from './local-orphaned-worktree-cleanup'
import { recoverPartialLocalWorktreeRemoval } from './local-worktree-removal-recovery'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-orphan-cleanup-')))
})

afterEach(() => removeTree(scratchDir))

const LEFTOVER_MESSAGE = 'Worktree is no longer registered with Git but its directory remains.'

const git = (...args: string[]) =>
  execFileAsync('git', [
    '-c',
    'user.name=Orphan',
    '-c',
    'user.email=orphan@example.invalid',
    ...args
  ])

async function checkoutWithSubfolder() {
  const repo = join(scratchDir, 'repo')
  const checkout = join(scratchDir, 'side')
  await git('init', '-q', repo)
  await mkdir(join(repo, 'sub'))
  await writeFile(join(repo, 'sub', 'seed.txt'), 'seed\n')
  await git('-C', repo, 'add', '-A')
  await git('-C', repo, 'commit', '-qm', 'seed')
  await git('-C', repo, 'worktree', 'add', '-q', checkout, '-b', 'side')
  return { repo, checkout, record: join(repo, '.git', 'worktrees', 'side') }
}

const leftoverRefusal = new Error(LEFTOVER_MESSAGE)

function recoverUnforced(repo: string, checkout: string, error: unknown) {
  return recoverPartialLocalWorktreeRemoval({
    error,
    force: false,
    leftoverRefusal,
    canonicalWorktreePath: checkout,
    repoPath: repo,
    localWorktreeGitOptions: {},
    registeredWorktree: { branch: 'refs/heads/side', head: '' },
    deleteBranch: false,
    closeWatcher: async () => {}
  })
}

const gitRemoveError = (repo: string, checkout: string): Promise<unknown> =>
  git('-C', repo, 'worktree', 'remove', checkout).then(
    () => expect.unreachable('git worktree remove should fail'),
    (error: unknown) => error
  )

it('keeps uncommitted work in a checkout whose Git record vanished until the deletion is forced', async () => {
  const { repo, checkout, record } = await checkoutWithSubfolder()
  await writeFile(join(checkout, 'sub', 'seed.txt'), 'edited\n')
  await writeFile(join(checkout, 'new.txt'), 'untracked\n')
  await rm(record, { recursive: true })
  const cleanup = (force: boolean) =>
    cleanupLocalOrphanedWorktreeDirectory(
      repo,
      checkout,
      {},
      force ? null : leftoverRefusal,
      async () => {}
    )

  await expect(cleanup(false)).rejects.toThrow(LEFTOVER_MESSAGE)
  expect(await readFile(join(checkout, 'sub', 'seed.txt'), 'utf8')).toBe('edited\n')
  expect(await readFile(join(checkout, 'new.txt'), 'utf8')).toBe('untracked\n')

  await cleanup(true)
  expect(existsSync(checkout)).toBe(false)
})

it('keeps a file written after the checks when Git refuses and its record then vanishes', async () => {
  const { repo, checkout, record } = await checkoutWithSubfolder()
  await writeFile(join(checkout, 'new.txt'), 'untracked\n')
  const refusal = await gitRemoveError(repo, checkout)
  await rm(record, { recursive: true })

  // Orca's own last check throws without an exit code, before Git is called.
  const companionRefusal = new Error('Companion repositories have uncommitted or untracked changes')
  for (const error of [refusal, companionRefusal]) {
    await expect(recoverUnforced(repo, checkout, error)).rejects.toThrow(LEFTOVER_MESSAGE)
  }
  expect(await readFile(join(checkout, 'new.txt'), 'utf8')).toBe('untracked\n')
})

it.skipIf(process.platform === 'win32')(
  'finishes a deletion that Git began and could not complete',
  async () => {
    const { repo, checkout, record } = await checkoutWithSubfolder()
    await chmod(join(checkout, 'sub'), 0o555)
    const failure = await gitRemoveError(repo, checkout)
    await chmod(join(checkout, 'sub'), 0o755)
    expect(existsSync(record)).toBe(false)
    // Git may leave its link file for last; the leftover must be finished in that state too.
    await writeFile(join(checkout, '.git'), `gitdir: ${record}\n`)

    await recoverUnforced(repo, checkout, failure)
    expect(existsSync(checkout)).toBe(false)
  }
)
