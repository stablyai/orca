import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as pathComparison from '../../git/worktrees/catalog/worktree-path-comparison'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  isOwnedWorktreeTrashPath,
  isProtectedWorktreeTrashPath,
  pendingWorktreeRemovals,
  recordedWorktreeRemovals,
  setWorktreeRemovalRecordsDirectory,
  tryClaimWorktreeTrashPath
} from './worktree-removal-table'
import { claimWorktreeTrashPath } from './worktree-trash-claim'
import {
  collectWorktreeTrashSweepRoots,
  sweepStaleWorktreeTrash,
  WORKTREE_TRASH_DIR_NAME
} from './worktree-trash'

function makeRecord(index: number, trashPath: string): WorktreeRemovalRecord {
  return {
    worktreeId: `repo::wt-${index}`,
    repoId: 'repo',
    repoPath: '/repo',
    worktreePath: `/ws/wt-${index}`,
    trashPath,
    branch: `branch-${index}`,
    head: '0'.repeat(40),
    deleteBranch: false,
    force: true,
    requestedAt: index
  }
}

describe('worktree trash ownership and sweep perf contract', () => {
  const createdDirs: string[] = []

  afterEach(async () => {
    pendingWorktreeRemovals.clear()
    failedWorktreeRemovals.clear()
    vi.restoreAllMocks()
    for (const dir of createdDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps trash ownership lookups linear O(N) across N and 10N records', () => {
    const measureCanonicalCalls = (n: number): number => {
      pendingWorktreeRemovals.clear()
      failedWorktreeRemovals.clear()
      const trashPaths: string[] = []
      for (let i = 0; i < n; i += 1) {
        const trash = `/ws/.orca-trash-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
        trashPaths.push(trash)
        const targetMap = i % 2 === 0 ? failedWorktreeRemovals : pendingWorktreeRemovals
        targetMap.set(`repo::wt-${i}`, makeRecord(i, trash))
      }
      const spy = vi.spyOn(pathComparison, 'canonicalWorktreePath')
      for (const trash of trashPaths) {
        expect(isOwnedWorktreeTrashPath(trash)).toBe(true)
        expect(tryClaimWorktreeTrashPath(trash)).toBeNull()
      }
      const unowned = '/ws/.orca-trash-ffffffff-ffff-4fff-8fff-ffffffffffff'
      const release = tryClaimWorktreeTrashPath(unowned)
      expect(release).not.toBeNull()
      expect(tryClaimWorktreeTrashPath(unowned)).toBeNull()
      release?.()
      const calls = spy.mock.calls.length
      spy.mockRestore()
      return calls
    }

    const callsN = measureCanonicalCalls(500)
    const calls10N = measureCanonicalCalls(5000)

    // Linear O(N): 10N must be ~10x N, never ~100x N (quadratic).
    expect(calls10N / callsN).toBeLessThan(15)
    expect(calls10N).toBeLessThan(20_000)
  })

  it('tracks trash ownership across pending -> claimWorktreeTrashPath -> failed -> delete', async () => {
    const recordsDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-trash-lifecycle-')))
    createdDirs.push(recordsDir)
    setWorktreeRemovalRecordsDirectory(recordsDir)
    const id = 'repo::wt-lifecycle'
    const trash = '/ws/.orca-trash-11111111-2222-4333-8444-555555555555'
    const record = makeRecord(1, '')
    delete record.trashPath
    record.worktreeId = id

    try {
      pendingWorktreeRemovals.set(id, record)
      recordedWorktreeRemovals.add(record)
      expect(isOwnedWorktreeTrashPath(trash)).toBe(false)

      await claimWorktreeTrashPath(id, trash, { expectedMarker: '/repo/.git/worktrees/wt-1#42' })
      expect(isOwnedWorktreeTrashPath(trash)).toBe(true)
      expect(tryClaimWorktreeTrashPath(trash)).toBeNull()

      pendingWorktreeRemovals.delete(id)
      expect(isOwnedWorktreeTrashPath(trash)).toBe(false)

      failedWorktreeRemovals.set(id, { ...record, trashPath: trash })
      expect(isOwnedWorktreeTrashPath(trash)).toBe(true)
      expect(isProtectedWorktreeTrashPath(trash)).toBe(true)
      expect(tryClaimWorktreeTrashPath(trash)).toBeNull()

      failedWorktreeRemovals.delete(id)
      expect(isOwnedWorktreeTrashPath(trash)).toBe(false)
      expect(isProtectedWorktreeTrashPath(trash)).toBe(false)
    } finally {
      await closeWorktreeRemovalRecords()
    }
  })

  it('enumerates known nested repo containers directly past >200 flat directories', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-sweep-containers-')))
    createdDirs.push(root)
    const workspaceRoot = join(root, 'workspaces')
    await mkdir(workspaceRoot, { recursive: true })
    // Create 205 flat worktree directories sorted before the nested repo container.
    await Promise.all(
      Array.from({ length: 205 }, (_, i) =>
        mkdir(join(workspaceRoot, `aaa-flat-${String(i).padStart(3, '0')}`))
      )
    )
    const repoPath = join(root, 'zzz-nested-repo')
    await mkdir(repoPath, { recursive: true })
    const nestedLegacyTrash = join(
      workspaceRoot,
      'zzz-nested-repo',
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    await mkdir(nestedLegacyTrash, { recursive: true })
    await writeFile(join(nestedLegacyTrash, 'stale.txt'), 'stale\n')
    const unrecordedSibling = join(
      workspaceRoot,
      'zzz-nested-repo',
      '.orca-trash-11111111-2222-4333-8444-555555555555'
    )
    await mkdir(unrecordedSibling, { recursive: true })
    await writeFile(join(unrecordedSibling, 'keep.txt'), 'keep\n')

    const sweepRoots = collectWorktreeTrashSweepRoots(
      [
        {
          id: 'repo-z',
          path: repoPath,
          displayName: 'zzz-nested-repo',
          badgeColor: '',
          addedAt: 0
        }
      ],
      { workspaceDir: workspaceRoot, nestWorkspaces: true }
    )
    expect(sweepRoots).toContain(join(workspaceRoot, 'zzz-nested-repo'))
    const result = await sweepStaleWorktreeTrash(sweepRoots, {
      isOwned: isOwnedWorktreeTrashPath,
      tryClaim: tryClaimWorktreeTrashPath
    })

    expect(result.removed).toBe(1)
    expect(existsSync(nestedLegacyTrash)).toBe(false)
    expect(existsSync(unrecordedSibling)).toBe(true)
  })
})
