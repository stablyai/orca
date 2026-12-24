import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'

const { graph, findAdminDir, matchesAdminPath, isPathMissing, removeTree, lstat, rename, rmdir } =
  vi.hoisted(() => ({
    graph: vi.fn(),
    findAdminDir: vi.fn(),
    matchesAdminPath: vi.fn(),
    isPathMissing: vi.fn(),
    removeTree: vi.fn(),
    lstat: vi.fn(),
    rename: vi.fn(),
    rmdir: vi.fn()
  }))

vi.mock('../catalog/worktree-list-reader', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  readTranslatedWorktreeGraph: graph
}))
vi.mock('../../../../shared/git/worktrees/git-worktree-admin', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  findLinkedWorktreeGitDirectory: findAdminDir,
  doesLinkedWorktreeAdminMatchPath: matchesAdminPath
}))
vi.mock('../../../workspaces/removal/worktree-removal-safety', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  isWorktreePathMissing: isPathMissing
}))
vi.mock('../../../../shared/file-write/windows-transient-lock-removal', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  removeTree
}))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  lstat,
  rename,
  rmdir
}))

import { listWorktreesStrict } from '../catalog/worktree-listing'
import { removeMissingWorktreeRegistration } from './missing-worktree-registration-removal'

const INCOMPLETE_ERROR_CODE = 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE'
const missingEntry = Object.assign(new Error('missing'), { code: 'ENOENT' })
const mainWorktree: GitWorktreeInfo = {
  path: '/repo',
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true
}

function createIncompleteDrainError(): Error & { code: string } {
  return Object.assign(new Error('Git stdout did not finish after exit.'), {
    code: INCOMPLETE_ERROR_CODE
  })
}

beforeEach(() => {
  findAdminDir.mockResolvedValue('/repo/.git/worktrees/wt')
  matchesAdminPath.mockResolvedValue(true)
  isPathMissing.mockResolvedValue(true)
  removeTree.mockResolvedValue(undefined)
  lstat.mockRejectedValue(missingEntry)
  rename.mockResolvedValue(undefined)
  rmdir.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.resetAllMocks()
})

it('listWorktreesStrict retries once on an incomplete-stdout drain', async () => {
  graph.mockRejectedValueOnce(createIncompleteDrainError()).mockResolvedValueOnce([mainWorktree])

  await expect(listWorktreesStrict('/repo')).resolves.toEqual([mainWorktree])
  expect(graph).toHaveBeenCalledTimes(2)
})

it('listWorktreesStrict propagates when the retry also drains incomplete', async () => {
  graph
    .mockRejectedValueOnce(createIncompleteDrainError())
    .mockRejectedValueOnce(createIncompleteDrainError())

  await expect(listWorktreesStrict('/repo')).rejects.toMatchObject({
    code: INCOMPLETE_ERROR_CODE
  })
  expect(graph).toHaveBeenCalledTimes(2)
})

it('removeMissingWorktreeRegistration tolerates an incomplete drain after disposing the admin dir', async () => {
  graph.mockRejectedValue(createIncompleteDrainError())

  await expect(removeMissingWorktreeRegistration('/repo', '/repo-wt')).resolves.toBeUndefined()
  expect(removeTree).toHaveBeenCalledTimes(1)
  expect(graph).toHaveBeenCalledTimes(2)
})

it('removeMissingWorktreeRegistration rejects an incomplete drain when no admin dir was disposed', async () => {
  findAdminDir.mockResolvedValue(null)
  graph.mockRejectedValue(createIncompleteDrainError())

  await expect(removeMissingWorktreeRegistration('/repo', '/repo-wt')).rejects.toMatchObject({
    code: INCOMPLETE_ERROR_CODE
  })
  expect(removeTree).not.toHaveBeenCalled()
  expect(graph).toHaveBeenCalledTimes(2)
})
