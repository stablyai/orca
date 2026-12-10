import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type * as WorktreeListReader from '../../../git/worktrees/catalog/worktree-list-reader'
import type { RegisteredWorktreeRootStore } from './registered-worktree-root-store'

const mocks = vi.hoisted(() => ({ readGraph: vi.fn() }))
// Fake only the Git subprocess so the real listing layers run.
vi.mock('../../../git/worktrees/catalog/worktree-list-reader', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListReader>()),
  readTranslatedWorktreeGraph: mocks.readGraph
}))
import {
  invalidateAuthorizedRootsCache,
  rebuildAuthorizedRootsCache,
  registerWorktreeRootsForRepo,
  resolveRegisteredWorktreePath
} from './registered-worktree-roots-cache'

let tempDir: string
let repo: Repo
let taskFolderRoot: string
let worktreeMeta: Record<string, WorktreeMeta>

const baseMeta: WorktreeMeta = {
  displayName: 'task',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

function fixture(): RegisteredWorktreeRootStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: root authorization reads only these store members.
  return {
    getRepos: () => [repo],
    getProjects: () => [],
    getSettings: () => ({}),
    getAllWorktreeMeta: () => worktreeMeta
  } as unknown as RegisteredWorktreeRootStore
}

beforeEach(() => {
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-roots-task-folder-')))
  repo = {
    id: 'anchor',
    path: join(tempDir, 'anchor'),
    displayName: 'anchor',
    badgeColor: '#000',
    addedAt: 0
  }
  taskFolderRoot = join(tempDir, 'workspaces', 'task')
  mkdirSync(repo.path)
  mkdirSync(taskFolderRoot, { recursive: true })
  worktreeMeta = {
    [`anchor::${repo.path}::workspace:00000000-0000-0000-0000-000000000000`]: {
      ...baseMeta,
      taskFolderRoot
    }
  }
  mocks.readGraph.mockReset()
  mocks.readGraph.mockRejectedValue(new Error('fatal: not a git repository'))
  invalidateAuthorizedRootsCache()
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('Task Folder roots in registered worktree authorization', () => {
  it('keeps a Task Folder root authorized after the anchor repo is listed again', async () => {
    const store = fixture()
    // Workspace creation registers the root, but Git never lists it on the next rebuild.
    registerWorktreeRootsForRepo(store, repo, [repo.path, taskFolderRoot])
    await expect(resolveRegisteredWorktreePath(taskFolderRoot, store)).resolves.toBe(taskFolderRoot)
    await rebuildAuthorizedRootsCache(store)

    await expect(resolveRegisteredWorktreePath(taskFolderRoot, store)).resolves.toBe(taskFolderRoot)
  })

  it('denies an unrelated path and a Task Folder root owned by another host', async () => {
    const remoteRoot = join(tempDir, 'remote-task')
    const unrelated = join(tempDir, 'unrelated')
    mkdirSync(remoteRoot)
    mkdirSync(unrelated)
    worktreeMeta[`anchor::${repo.path}::workspace:11111111-1111-1111-1111-111111111111`] = {
      ...baseMeta,
      taskFolderRoot: remoteRoot,
      hostId: 'ssh:devbox'
    }
    const store = fixture()

    await expect(resolveRegisteredWorktreePath(unrelated, store)).rejects.toThrow(
      'Access denied: unknown repository or worktree path'
    )
    await expect(resolveRegisteredWorktreePath(remoteRoot, store)).rejects.toThrow(
      'Access denied: unknown repository or worktree path'
    )
  })
})
