import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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

async function checkoutWithVanishedRecord(): Promise<{ repo: string; checkout: string }> {
  const repo = join(scratchDir, 'repo')
  const checkout = join(scratchDir, 'side')
  const git = (...args: string[]) =>
    execFileAsync('git', [
      '-c',
      'user.name=Orphan',
      '-c',
      'user.email=orphan@example.invalid',
      ...args
    ])
  await git('init', '-q', repo)
  await writeFile(join(repo, 'seed.txt'), 'seed\n')
  await git('-C', repo, 'add', '-A')
  await git('-C', repo, 'commit', '-qm', 'seed')
  await git('-C', repo, 'worktree', 'add', '-q', checkout, '-b', 'side')
  await writeFile(join(checkout, 'seed.txt'), 'edited\n')
  await writeFile(join(checkout, 'new.txt'), 'untracked\n')
  await rm(join(repo, '.git', 'worktrees', 'side'), { recursive: true })
  return { repo, checkout }
}

async function expectWorkKept(checkout: string): Promise<void> {
  expect(await readFile(join(checkout, 'seed.txt'), 'utf8')).toBe('edited\n')
  expect(await readFile(join(checkout, 'new.txt'), 'utf8')).toBe('untracked\n')
}

it('keeps uncommitted work in a checkout whose Git record vanished until the deletion is forced', async () => {
  const { repo, checkout } = await checkoutWithVanishedRecord()
  const cleanup = (force: boolean) =>
    cleanupLocalOrphanedWorktreeDirectory(repo, checkout, {}, force, async () => {})

  await expect(cleanup(false)).rejects.toThrow(
    'Worktree is no longer registered with Git but its directory remains.'
  )
  await expectWorkKept(checkout)

  await cleanup(true)
  expect(existsSync(checkout)).toBe(false)
})

it('finishes an unforced deletion only if Git had begun it, whatever language Git speaks', async () => {
  const { repo, checkout } = await checkoutWithVanishedRecord()
  const recover = (code: number) =>
    recoverPartialLocalWorktreeRemoval({
      error: Object.assign(new Error("'side' ist kein Arbeitsverzeichnis"), { code }),
      force: false,
      canonicalWorktreePath: checkout,
      repoPath: repo,
      localWorktreeGitOptions: {},
      registeredWorktree: { branch: 'refs/heads/side', head: '' },
      deleteBranch: false,
      closeWatcher: async () => {}
    })

  // `git worktree remove` exits 128 when it refuses and 255 when it could not delete every file.
  expect(await recover(128)).toBeUndefined()
  await expectWorkKept(checkout)

  await recover(255)
  expect(existsSync(checkout)).toBe(false)
})
