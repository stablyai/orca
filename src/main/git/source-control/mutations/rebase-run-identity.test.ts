import type * as FsPromises from 'node:fs/promises'
import { rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { abortRebase } from './git-conflict-operation'
import { assertOperationRunIdentity, readOperationRunIdentity } from './operation-run-identity'
import { createConflictingRebaseRepo } from './rebase-real-git.test-fixture'

// Rewrites bigint stats of the rebase state to look like a filesystem with no birth time that
// reuses inodes: the dir reads as inode dirIno (7) and head-name as inode 11, with
// head-name's ctime a fixed offset from the mtime the test sets, so utimes alone decides each reading.
const fsView = vi.hoisted<{
  birthtimeNs: bigint | null
  dirIno: bigint
  ctimeOffsetNs: bigint
  failMergeDir: boolean
  afterDirStat: (() => void) | null
}>(() => ({
  birthtimeNs: null,
  dirIno: 7n,
  ctimeOffsetNs: 3n,
  failMergeDir: false,
  afterDirStat: null
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const stat = vi.fn(async (target: string, options?: { bigint?: boolean }) => {
    const match = /[\\/](rebase-merge|rebase-apply)([\\/]head-name)?$/.exec(String(target))
    if (fsView.birthtimeNs === null || !options?.bigint || !match) {
      return actual.stat(target, options)
    }
    if (fsView.failMergeDir && match[1] === 'rebase-merge' && !match[2]) {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    }
    const real = await actual.stat(target, { bigint: true })
    if (match[2]) {
      const ctimeNs = real.mtimeNs + fsView.ctimeOffsetNs
      return { ...real, ino: 11n, birthtimeNs: fsView.birthtimeNs, ctimeNs }
    }
    const reading = { ...real, ino: fsView.dirIno, birthtimeNs: fsView.birthtimeNs }
    // Runs after this reading is taken, so the caller's next stat sees what the hook changed.
    const afterDirStat = fsView.afterDirStat
    fsView.afterDirStat = null
    afterDirStat?.()
    return reading
  })
  return { ...actual, stat, default: { ...actual, stat } }
})

// Seconds since the epoch; fractional ones are sub-second readings.
const RUN_1_START = 1_700_000_000.25
const RUN_2_START = 1_700_000_000.5
// A zero FILETIME converted to Unix time; statx without a birth time reports 0 instead.
const FILETIME_ZERO_NS = -11_644_473_600_000_000_000n

describe('paused rebase run identity without a birth time', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    fsView.birthtimeNs = null
    fsView.dirIno = 7n
    fsView.ctimeOffsetNs = 3n
    fsView.failMergeDir = false
    fsView.afterDirStat = null
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function startPausedRebase(backend: 'merge' | 'apply' = 'merge') {
    const repo = createConflictingRebaseRepo(tempPaths)
    const dir = backend === 'apply' ? 'rebase-apply' : 'rebase-merge'
    const stateDir = join(repo.repoPath, '.git', dir)
    const tolerateStop = (...args: string[]) => {
      try {
        repo.git(...args)
      } catch {
        // A rebase that stops on a conflict exits non-zero by design.
      }
    }
    /** Starts the rebase and dates its head-name, as Git would when the run starts. */
    const start = (startedAt: number) => {
      tolerateStop('rebase', ...(backend === 'apply' ? ['--apply'] : []), 'main')
      utimesSync(join(stateDir, 'head-name'), startedAt, startedAt)
    }
    const restart = (startedAt: number) => {
      repo.git('rebase', '--abort')
      start(startedAt)
    }
    const continueToNextStop = () => {
      repo.write('a.txt', 'resolved a\n')
      repo.git('add', 'a.txt')
      tolerateStop('rebase', '--continue')
    }
    start(RUN_1_START)
    return { ...repo, dir, restart, continueToNextStop, stateDir }
  }

  it.each([
    ['merge', 0n],
    ['apply', FILETIME_ZERO_NS]
  ] as const)(
    'tells a restarted %s-backend run apart (birth time %s) and refuses a stale confirm',
    async (backend, birthtimeNs) => {
      fsView.birthtimeNs = birthtimeNs
      const { repoPath, git, dir, restart, continueToNextStop } = startPausedRebase(backend)
      const armed = await readOperationRunIdentity(repoPath, 'rebase')
      expect(armed).toBe(`${dir}:7:head-name:11:1700000000250000003:1700000000250000000`)

      // A later step of the same run keeps the identity, so an Abort shown before it still runs.
      continueToNextStop()
      expect(git('status')).toMatch(/rebase/)
      expect(await readOperationRunIdentity(repoPath, 'rebase')).toBe(armed)

      // The same rebase starts again and reuses both inodes; only head-name's times differ.
      restart(RUN_2_START)
      const restarted = await readOperationRunIdentity(repoPath, 'rebase')
      expect(restarted).toBe(`${dir}:7:head-name:11:1700000000500000003:1700000000500000000`)

      await expect(abortRebase(repoPath, {}, { expectedRunIdentity: armed! })).rejects.toThrow(
        /changed after Abort was chosen/
      )
      // Refused, so the restarted run is still paused and a retry against it aborts it.
      expect(await readOperationRunIdentity(repoPath, 'rebase')).toBe(restarted)
      await abortRebase(repoPath, {}, { expectedRunIdentity: restarted! })
      expect(await readOperationRunIdentity(repoPath, 'rebase')).toBeNull()
      await expect(assertOperationRunIdentity(repoPath, 'rebase', restarted!)).rejects.toThrow(
        /changed after Abort was chosen/
      )
    }
  )

  it('refuses when the run is swapped between reading the dir and head-name', async () => {
    fsView.birthtimeNs = 0n
    const { repoPath, restart } = startPausedRebase()
    const armed = 'rebase-merge:7:head-name:11:1700000000250000003:1700000000250000000'
    expect(await readOperationRunIdentity(repoPath, 'rebase')).toBe(armed)
    // Run 2 replaces run 1 right after the check reads run 1's dir: a new dir inode, but a
    // head-name that reuses run 1's inode and reads the same times.
    fsView.afterDirStat = () => {
      restart(RUN_1_START)
      fsView.dirIno = 8n
    }
    await expect(assertOperationRunIdentity(repoPath, 'rebase', armed)).rejects.toThrow(
      /changed after Abort was chosen/
    )
  })
})
