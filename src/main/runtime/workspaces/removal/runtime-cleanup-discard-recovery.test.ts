import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { CheckoutIdentityRefusal } from '../../../../shared/worktree/removal/removal'
import type * as WorktreeRemoval from '../../../git/worktrees/removal/worktree-removal'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { removeWindowsCheckout } from '../../../git/worktrees/removal/windows-worktree-removal'
import { finishRuntimeLocalWorktreeRemoval } from './runtime-local-worktree-removal-finish'

installRealWorkerThreadChildProcesses()
const execFileAsync = promisify(execFile)
let removalError = ''
vi.mock('../../../git/worktrees/removal/worktree-removal', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeRemoval>()
  return {
    ...actual,
    removeWorktree: async (...args: Parameters<typeof actual.removeWorktree>) => {
      await args[3]?.beforeCheckoutDelete?.()
      throw new Error(removalError)
    }
  }
})

async function createLinkedCheckout(directory: string): Promise<{
  repoPath: string
  worktreePath: string
  gitFile: string
  head: string
}> {
  const repoPath = join(directory, 'repo')
  const worktreePath = join(directory, 'checkout')
  await mkdir(repoPath)
  await execFileAsync('git', ['init', '-q'], { cwd: repoPath })
  await writeFile(join(repoPath, 'seed.txt'), 'seed')
  await execFileAsync('git', ['add', '-A'], { cwd: repoPath })
  await execFileAsync(
    'git',
    [
      '-c',
      'user.name=Removal',
      '-c',
      'user.email=removal@example.invalid',
      'commit',
      '-qm',
      'seed'
    ],
    { cwd: repoPath }
  )
  await execFileAsync('git', ['worktree', 'add', '-q', worktreePath, '-b', 'abandoned'], {
    cwd: repoPath
  })
  const gitFile = await readFile(join(worktreePath, '.git'), 'utf8')
  const head = (await readFile(join(repoPath, '.git', 'refs', 'heads', 'abandoned'), 'utf8')).trim()
  return { repoPath, worktreePath, gitFile, head }
}

// Windows native deletion has no Git-error recovery branch.
it
  .skipIf(process.platform === 'win32')
  .each(['Git filesystem removal failed', 'checkout is not a working tree'])(
  'rechecks cleanup eligibility after watcher teardown during fallback: %s',
  async (error) => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-discard-recovery-'))
    try {
      const { repoPath, worktreePath, gitFile, head } = await createLinkedCheckout(directory)
      await execFileAsync('git', ['worktree', 'remove', '--force', worktreePath], { cwd: repoPath })
      await mkdir(worktreePath)
      await writeFile(join(worktreePath, '.git'), gitFile)
      await writeFile(join(worktreePath, 'local-change.txt'), 'abandoned')
      const marker = await readCheckoutMarkerIdentity(worktreePath)
      expect(marker).toBeDefined()
      removalError = error
      await expect(
        finishRuntimeLocalWorktreeRemoval(
          {
            repo: { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 },
            target: { id: 'repo::abandoned' },
            removedPushTarget: undefined,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard vetoes before metadata/purge can read the runtime store.
            store: {} as RuntimeStore,
            localOptions: {},
            force: true,
            deleteBranch: false,
            closeWatchers: async () => {
              await writeFile(join(worktreePath, 'local-change.txt'), 'fresh work')
            },
            preserveBranchHead: (value) => value ?? {},
            finishRemoval: async () => {}
          },
          {
            path: worktreePath,
            branch: 'refs/heads/abandoned',
            head,
            isMainWorktree: false,
            isBare: false
          },
          { finish: async () => {} },
          undefined,
          async () => {
            if ((await readFile(join(worktreePath, 'local-change.txt'), 'utf8')) === 'fresh work') {
              throw new CheckoutIdentityRefusal('Workspace became active; files were kept')
            }
          },
          { expectedMarker: marker }
        )
      ).rejects.toThrow('Workspace became active; files were kept')
      expect(await readFile(join(worktreePath, 'local-change.txt'), 'utf8')).toBe('fresh work')
      expect(
        (await readFile(join(repoPath, '.git', 'refs', 'heads', 'abandoned'), 'utf8')).trim()
      ).toBe(head)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
)

it('keeps the native Windows child-delete guard after authorization and directory reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-discard-native-'))
  try {
    const { repoPath, worktreePath, head } = await createLinkedCheckout(directory)
    await writeFile(join(worktreePath, 'local-change.txt'), 'fresh work')
    await expect(
      removeWindowsCheckout(repoPath, worktreePath, true, {
        knownRemovedWorktree: { branch: 'refs/heads/abandoned', head },
        expectedMarker: await readCheckoutMarkerIdentity(worktreePath),
        beforeCheckoutDelete: async () => {
          if ((await readFile(join(worktreePath, 'local-change.txt'), 'utf8')) === 'fresh work') {
            throw new CheckoutIdentityRefusal('Workspace became active; files were kept')
          }
        }
      })
    ).rejects.toThrow('Workspace became active; files were kept')
    expect(await readFile(join(worktreePath, 'local-change.txt'), 'utf8')).toBe('fresh work')
    expect(
      (await readFile(join(repoPath, '.git', 'refs', 'heads', 'abandoned'), 'utf8')).trim()
    ).toBe(head)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
