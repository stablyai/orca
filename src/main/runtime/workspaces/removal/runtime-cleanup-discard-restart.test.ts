import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  drainBackgroundWorktreeRemovals,
  loadWorktreeRemovalRecords,
  resumeInterruptedWorktreeRemovals,
  waitForPendingWorktreeRemoval
} from '../../../workspaces/removal/worktree-background-removal'
import {
  failedWorktreeRemovals,
  pendingWorktreeRemovals,
  setWorktreeRemovalRecordsDirectory
} from '../../../workspaces/removal/worktree-removal-table'
import {
  readWorktreeRemovalRecords,
  writeWorktreeRemovalRecords,
  worktreeRemovalRecordsFile
} from '../../../workspaces/removal/worktree-removal-records'
import { interruptedLocalWorktreeRemovalJob } from './runtime-interrupted-local-worktree-removal'

installRealWorkerThreadChildProcesses()
const execFileAsync = promisify(execFile)

function testRuntimeStore(repoPath: string): RuntimeStore {
  const repo = { id: 'repo', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only repo/meta/settings lookups are reached before the resumed cleanup refuses.
  return Object.assign({} as RuntimeStore, {
    getRepos: () => [repo],
    getRepo: () => repo,
    getWorktreeMeta: () => undefined,
    getSettings: () => ({})
  })
}

async function initRepo(path: string): Promise<void> {
  await mkdir(path, { recursive: true })
  await execFileAsync('git', ['init', '-q'], { cwd: path })
  await writeFile(join(path, 'seed.txt'), 'seed\n')
  await execFileAsync('git', ['add', '-A'], { cwd: path })
  await execFileAsync(
    'git',
    [
      '-c',
      'user.email=removal@example.invalid',
      '-c',
      'user.name=Removal',
      'commit',
      '-qm',
      'seed'
    ],
    { cwd: path }
  )
}

it('does not resume automatic local-change discard from a saved force bit after restart', async () => {
  const scratchDir = await mkdtemp(join(tmpdir(), 'orca-discard-restart-'))
  const repoPath = join(scratchDir, 'repo')
  const worktreePath = join(scratchDir, 'checkout')
  const recordsDir = join(scratchDir, 'records')
  const worktreeId = 'repo::abandoned'
  try {
    await mkdir(recordsDir, { recursive: true })
    await initRepo(repoPath)
    await execFileAsync('git', ['worktree', 'add', '-q', worktreePath, '-b', 'abandoned'], {
      cwd: repoPath
    })
    const head = await readFile(join(repoPath, '.git', 'refs', 'heads', 'abandoned'), 'utf8')
    await writeWorktreeRemovalRecords(recordsDir, () => [
      {
        worktreeId,
        repoId: 'repo',
        repoPath,
        worktreePath,
        branch: 'abandoned',
        head: head.trim(),
        gitdir: undefined,
        deleteBranch: false,
        force: true,
        cleanupDiscard: true,
        requestedAt: 1
      }
    ])
    expect(
      JSON.parse(await readFile(worktreeRemovalRecordsFile(recordsDir), 'utf8'))
    ).toMatchObject({ version: 2 })
    await writeFile(join(worktreePath, 'local-change.txt'), 'edited after cleanup was accepted')
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await loadWorktreeRemovalRecords(recordsDir)
    resumeInterruptedWorktreeRemovals((record) =>
      interruptedLocalWorktreeRemovalJob(record, {
        store: testRuntimeStore(repoPath),
        acquireWatcherRemoval: async () => ({ finish: async () => {} }),
        closeWatchers: async () => {},
        preservedBranchCleanup: { preserveHead: (value) => value ?? {}, remember: () => {} },
        purge: () => {},
        onRemoved: () => {},
        publish: () => {}
      })
    )
    await expect(waitForPendingWorktreeRemoval(worktreeId)).rejects.toThrow(
      'Automatic cleanup was interrupted before deletion'
    )
    expect(await readFile(join(worktreePath, 'local-change.txt'), 'utf8')).toBe(
      'edited after cleanup was accepted'
    )
    expect((await readWorktreeRemovalRecords(recordsDir))[0]?.cleanupDiscard).toBe(true)
  } finally {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    await drainBackgroundWorktreeRemovals()
    setWorktreeRemovalRecordsDirectory(null)
    await rm(scratchDir, { recursive: true, force: true })
  }
})
