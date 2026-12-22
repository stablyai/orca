import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { gitListingDrivePathSpelling } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  preserveFolderUpgradeWorktreePath,
  preserveFolderUpgradeWorktreePathAsync
} from './folder-upgrade-worktree-path'

let scratch = ''

beforeEach(() => {
  scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-folder-upgrade-path-')))
})

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
})

it('preserves verbatim repo.path when a symlinked listing matches repo.path with forward slashes (#76125)', async () => {
  const renamed = join(scratch, 'renamed')
  const original = join(scratch, 'original')
  mkdirSync(renamed)
  symlinkSync(renamed, original, 'junction')

  const repo: Repo = {
    id: 'repo-1',
    kind: 'git',
    path: original,
    folderUpgradeGitRootPath: gitListingDrivePathSpelling(renamed),
    displayName: 'original',
    badgeColor: '#000000',
    addedAt: 1
  }
  const worktrees = [
    {
      path: gitListingDrivePathSpelling(original),
      head: 'abc123',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
  ]

  expect(preserveFolderUpgradeWorktreePath(repo, worktrees)[0]?.path).toBe(repo.path)
  expect((await preserveFolderUpgradeWorktreePathAsync(repo, worktrees))[0]?.path).toBe(repo.path)
})

it('preserves backslash Windows repo.path when worktree.path uses forward slashes and gitRoot points elsewhere', async () => {
  const repoPath = 'C:\\Users\\dev\\original'
  const worktrees = [
    {
      path: 'C:/Users/dev/original',
      head: 'abc123',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
  ]

  const result = await preserveFolderUpgradeWorktreePathAsync(
    {
      kind: 'git',
      path: repoPath,
      folderUpgradeGitRootPath: 'C:/Users/dev/renamed',
      wslBridgeOffline: true
    },
    worktrees
  )
  expect(result[0]?.path).toBe(repoPath)
})
