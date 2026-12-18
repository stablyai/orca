// Real Git: a checkout changed after acceptance must survive a normal removal.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
import {
  loadWorktreeRemovalRecords,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import { CheckoutIdentityRefusal } from '../../../workspaces/removal/worktree-removal-leftover'
import { removeRuntimeRegisteredLocalWorktree } from './runtime-registered-local-worktree-removal'

const execFileAsync = promisify(execFile)
installRealWorkerThreadChildProcesses()

let scratchDir = ''
let repoPath = ''
let worktreePath = ''

async function git(args: string[], cwd: string): Promise<void> {
  await execFileAsync('git', args, { cwd })
}

beforeEach(async () => {
  scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-registered-removal-')))
  await mkdir(join(scratchDir, 'records'), { recursive: true })
  await loadWorktreeRemovalRecords(join(scratchDir, 'records'))
  repoPath = join(scratchDir, 'repo')
  worktreePath = join(scratchDir, 'feature')
  await mkdir(repoPath)
  await git(['init', '-q', '-b', 'main'], repoPath)
  await git(['config', 'user.email', 'removal@example.invalid'], repoPath)
  await git(['config', 'user.name', 'Worktree Removal'], repoPath)
  await git(['config', 'maintenance.auto', 'false'], repoPath)
  await writeFile(join(repoPath, 'seed.txt'), 'seed\n')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'seed'], repoPath)
  await git(['worktree', 'add', '-q', worktreePath, '-b', 'feature'], repoPath)
})

afterEach(async () => {
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  await removeTree(scratchDir)
})

async function registeredRow(path: string): Promise<GitWorktreeInfo> {
  const worktree = (await listWorktreesStrict(repoPath)).find((row) =>
    areWorktreePathsEqual(row.path, path)
  )
  if (!worktree) {
    throw new Error(`Missing registered worktree at ${path}`)
  }
  return worktree
}

it('keeps a checkout committed while a normal removal stops terminals', async () => {
  const registered = await registeredRow(worktreePath)
  const file = join(worktreePath, 'seed.txt')
  const remove = (): Promise<RemoveWorktreeResult> =>
    removeRuntimeRegisteredLocalWorktree({
      repo: { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 },
      target: { id: `repo::${worktreePath}`, repoId: 'repo', path: worktreePath },
      registeredWorktree: registered,
      removedPushTarget: undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal never reads this store in the test.
      store: {} as RuntimeStore,
      localOptions: {},
      hasLocalOptions: false,
      force: false,
      runHooks: false,
      allowFailedArchiveHook: false,
      allowUnverifiedPtyStop: false,
      deleteBranch: false,
      isArchive: false,
      acquireWatcherRemoval: async () => ({ finish: async () => {} }),
      stopPtys: async () => {
        await writeFile(file, 'new work\n')
        await git(['commit', '-qam', 'new work'], worktreePath)
      },
      closeWatchers: async () => {},
      preserveBranchHead: (value) => value ?? {},
      finishRemoval: async () => {},
      onRemoved: () => {},
      publish: () => {}
    })

  await remove()
  await expect(waitForPendingWorktreeRemoval(`repo::${worktreePath}`)).rejects.toThrow(
    CheckoutIdentityRefusal
  )
  expect(await readFile(file, 'utf8')).toBe('new work\n')
})
