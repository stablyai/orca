import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { Repo } from '../../../shared/repository/repo-types'
import {
  collectWorktreeTrashSweepRoots,
  sweepStaleWorktreeTrash,
  WORKTREE_TRASH_DIR_NAME
} from './worktree-trash'

function makeLocalRepo(repoPath: string): Repo {
  return {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000000',
    addedAt: 1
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
      const roots = collectWorktreeTrashSweepRoots([repo], {
        workspaceDir: workspaceRoot,
        nestWorkspaces
      })
      expect(roots).toEqual([workspaceRoot])

      const result = await sweepStaleWorktreeTrash(roots)
      expect(result.removed).toBe(0)
      expect(existsSync(externalFile)).toBe(true)
    }
  })

  it('still sweeps legacy trash inside a real nested repo folder when nestWorkspaces is on', async () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')
    const nestedTrashEntry = join(
      workspaceRoot,
      'app',
      WORKTREE_TRASH_DIR_NAME,
      'wt-1700000000000-cafebabe'
    )
    const liveWorktreeFile = join(workspaceRoot, 'app', 'feature-1', 'keep.txt')

    await mkdir(repoPath, { recursive: true })
    await mkdir(nestedTrashEntry, { recursive: true })
    await writeFile(join(nestedTrashEntry, 'stale.txt'), 'stale\n')
    await mkdir(join(workspaceRoot, 'app', 'feature-1'), { recursive: true })
    await writeFile(liveWorktreeFile, 'live\n')

    const roots = collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: true
    })
    expect(roots).toEqual([workspaceRoot])

    const result = await sweepStaleWorktreeTrash(roots)
    expect(result.removed).toBe(1)
    expect(existsSync(nestedTrashEntry)).toBe(false)
    expect(existsSync(liveWorktreeFile)).toBe(true)
  })

  it('does not add a repo-name root when nestWorkspaces is off', () => {
    const repoPath = join(scratchDir, 'repos', 'app')
    const workspaceRoot = join(scratchDir, 'workspaces')

    const roots = collectWorktreeTrashSweepRoots([makeLocalRepo(repoPath)], {
      workspaceDir: workspaceRoot,
      nestWorkspaces: false
    })

    expect(roots).toEqual([workspaceRoot])
  })
})
