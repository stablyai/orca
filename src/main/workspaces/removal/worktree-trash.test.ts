import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Repo } from '../../../shared/repository/repo-types'
import {
  collectWorktreeTrashSweepRoots,
  sweepStaleWorktreeTrash,
  WORKTREE_TRASH_DIR_NAME
} from './worktree-trash'

function makeLocalRepo(repoPath: string, overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000000',
    addedAt: 1,
    ...overrides
  }
}

describe('worktree-trash legacy sweep roots', () => {
  let scratchDir: string

  beforeEach(async () => {
    scratchDir = await mkdtemp(join(tmpdir(), 'orca-worktree-trash-'))
  })

  afterEach(async () => {
    await rm(scratchDir, { recursive: true, force: true })
  })

  it('never follows a symlinked repo-name folder into another tree', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const externalTree = join(scratchDir, 'external-target')
    const externalTrashEntry = join(
      externalTree,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    const externalFile = join(externalTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(workspaceRoot, { recursive: true })
    await mkdir(externalTrashEntry, { recursive: true })
    await writeFile(externalFile, 'do not delete\n')

    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(externalTree, join(workspaceRoot, 'app'), symlinkType)

    const repo = makeLocalRepo(repoPath)
    for (const nestWorkspaces of [true, false]) {
      const roots = await collectWorktreeTrashSweepRoots([repo], {
        workspaceDir: workspaceRoot,
        nestWorkspaces
      })
      expect(roots.map((root) => root.path)).toEqual([workspaceRoot])

      const result = await sweepStaleWorktreeTrash(roots)
      expect(result.removed).toBe(0)
      expect(existsSync(externalFile)).toBe(true)
    }
  })

  it('skips deletion when an admitted repo root is swapped for a symlink between collection and sweep', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    const externalTree = join(scratchDir, 'external-target')
    const externalTrashEntry = join(
      externalTree,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-deadbeef'
    )
    const externalFile = join(externalTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(nestedRepoRoot, { recursive: true })
    await mkdir(externalTrashEntry, { recursive: true })
    await writeFile(externalFile, 'do not delete\n')

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots.map((root) => root.path)).toEqual([workspaceRoot, nestedRepoRoot])

    // Swap the previously real repo root for a symlink/junction before the sweep runs.
    await rm(nestedRepoRoot, { recursive: true, force: true })
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(externalTree, nestedRepoRoot, symlinkType)

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(0)
    expect(existsSync(externalFile)).toBe(true)
  })

  it('skips deletion when an admitted repo root is replaced by a different directory between collection and sweep', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    const replacementTrashEntry = join(
      nestedRepoRoot,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-feedface'
    )
    const replacementFile = join(replacementTrashEntry, 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(nestedRepoRoot, { recursive: true })

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots.map((root) => root.path)).toEqual([workspaceRoot, nestedRepoRoot])

    // Replace the admitted directory with a brand-new directory (new inode) before sweep.
    const movedAside = join(scratchDir, 'app-original')
    await rename(nestedRepoRoot, movedAside)
    await mkdir(replacementTrashEntry, { recursive: true })
    await writeFile(replacementFile, 'new directory content\n')

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(0)
    expect(existsSync(replacementFile)).toBe(true)
  })

  it('never admits a local root for a runtime-owned repo without a connectionId', async () => {
    const workspaceRoot = join(scratchDir, 'workspaces')
    const localTrashEntry = join(
      workspaceRoot,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-01234567'
    )
    const localFile = join(localTrashEntry, 'keep.txt')

    await mkdir(localTrashEntry, { recursive: true })
    await writeFile(localFile, 'must stay untouched\n')

    const runtimeRepo = makeLocalRepo('/remote/app', {
      executionHostId: 'runtime:other'
    })
    const roots = await collectWorktreeTrashSweepRoots([runtimeRepo], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots).toEqual([])

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(0)
    expect(existsSync(localFile)).toBe(true)
  })

  it('sweeps legacy trash inside a real nested repo folder when nestWorkspaces is on even past the 200-dir scan cap', async () => {
    const repoPath = join(scratchDir, 'repos', 'zz-app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'zz-app')
    const nestedTrashEntry = join(
      nestedRepoRoot,
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-cafebabe'
    )
    const liveWorktreeFile = join(nestedRepoRoot, 'feature-1', 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await Promise.all(
      Array.from({ length: 205 }, (_, i) =>
        mkdir(join(workspaceRoot, `a${String(i).padStart(3, '0')}`), { recursive: true })
      )
    )
    await mkdir(nestedTrashEntry, { recursive: true })
    await writeFile(join(nestedTrashEntry, 'stale.txt'), 'stale\n')
    await mkdir(join(nestedRepoRoot, 'feature-1'), { recursive: true })
    await writeFile(liveWorktreeFile, 'live\n')

    const roots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots.map((root) => root.path)).toEqual([workspaceRoot, nestedRepoRoot])

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(1)
    expect(existsSync(nestedTrashEntry)).toBe(false)
    expect(existsSync(liveWorktreeFile)).toBe(true)
  })

  it('does not add a repo-name root when nestWorkspaces is off or when the repo folder is missing', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedRepoRoot = join(workspaceRoot, 'app')
    await mkdir(nestedRepoRoot, { recursive: true })

    const offRoots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: false
    })
    expect(offRoots.map((root) => root.path)).toEqual([workspaceRoot])

    await rm(nestedRepoRoot, { recursive: true, force: true })
    const missingRoots = await collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(missingRoots.map((root) => root.path)).toEqual([workspaceRoot])
  })
})
