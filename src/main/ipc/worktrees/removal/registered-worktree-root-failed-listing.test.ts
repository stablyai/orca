import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import type * as WorktreeListReader from '../../../git/worktrees/catalog/worktree-list-reader'
import type * as WslUncAccessGate from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { RegisteredWorktreeRootStore } from './registered-worktree-root-store'

const mocks = vi.hoisted(
  (): { readGraph: Mock; duringDistroCheck: (() => Promise<void>) | null } => ({
    readGraph: vi.fn(),
    duringDistroCheck: null
  })
)
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslUncAccessGate>()
  return {
    ...actual,
    wslDistroForPath: (...args: Parameters<typeof actual.wslDistroForPath>) =>
      mocks.duringDistroCheck ? 'Ubuntu' : actual.wslDistroForPath(...args),
    blockedWslDistroForPath: async (...args: Parameters<typeof actual.blockedWslDistroForPath>) => {
      if (!mocks.duringDistroCheck) {
        return actual.blockedWslDistroForPath(...args)
      }
      await mocks.duringDistroCheck()
      return null
    }
  }
})
// Fake only the Git subprocess so the real lenient/strict listing layers decide what a failure means.
vi.mock('../../../git/worktrees/catalog/worktree-list-reader', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeListReader>()),
  readTranslatedWorktreeGraph: mocks.readGraph
}))
import { worktreeMeta } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  invalidateAuthorizedRootsCache,
  rebuildAuthorizedRootsCache,
  registerCreatedWorktreeRoot,
  resolveRegisteredWorktreePath
} from './registered-worktree-roots-cache'

let tempDir: string
let repo: Repo
let worktreePath: string

function row(path: string, isMainWorktree: boolean): GitWorktreeInfo {
  return { path, head: 'abc', branch: 'refs/heads/main', isBare: false, isMainWorktree }
}

function moveRepo(): ReturnType<typeof seedRecordedWslMove> {
  return seedRecordedWslMove({
    kind: 'repo',
    id: repo.id,
    displayName: repo.displayName,
    path: repo.path,
    distro: 'Ubuntu'
  })
}

function fixtureWithSavedWorkspace(path: string): RegisteredWorktreeRootStore {
  return {
    ...fixture(),
    getAllWorktreeMeta: () => ({
      [`${repo.id}::${path}`]: { ...worktreeMeta('chat'), hostId: 'local' as const }
    })
  }
}

function fixture(): RegisteredWorktreeRootStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: root authorization reads only these store members.
  return {
    getRepos: () => [repo],
    getProjects: () => [],
    getSettings: () => ({})
  } as unknown as RegisteredWorktreeRootStore
}

beforeEach(() => {
  tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-roots-listing-')))
  repo = {
    id: 'repo',
    path: join(tempDir, 'repo'),
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0
  }
  worktreePath = join(tempDir, 'improve-spinners')
  mkdirSync(repo.path)
  mkdirSync(worktreePath)
  mocks.readGraph.mockReset()
  mocks.duringDistroCheck = null
  invalidateAuthorizedRootsCache()
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('authorized worktree roots when the Git listing fails', () => {
  it('lists the repo again once Git recovers instead of keeping only the main checkout', async () => {
    const store = fixture()
    mocks.readGraph.mockRejectedValue(new Error('git worktree list timed out'))

    // A failed scan cannot prove the worktree belongs to the repo.
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).rejects.toThrow(
      'Access denied: unknown repository or worktree path'
    )

    mocks.readGraph.mockResolvedValue([row(repo.path, true), row(worktreePath, false)])
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).resolves.toBe(worktreePath)
  })

  it('keeps the last roots after a failed full rebuild and lists the repo again on the next miss', async () => {
    const store = fixture()
    const laterWorktreePath = join(tempDir, 'later-worktree')
    mkdirSync(laterWorktreePath)
    mocks.readGraph.mockResolvedValue([row(repo.path, true), row(worktreePath, false)])
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).resolves.toBe(worktreePath)

    mocks.readGraph.mockRejectedValue(new Error('git worktree list timed out'))
    await rebuildAuthorizedRootsCache(store)
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).resolves.toBe(worktreePath)

    mocks.readGraph.mockResolvedValue([
      row(repo.path, true),
      row(worktreePath, false),
      row(laterWorktreePath, false)
    ])
    await expect(resolveRegisteredWorktreePath(laterWorktreePath, store)).resolves.toBe(
      laterWorktreePath
    )
  })

  it('recognises a moved project by its saved workspaces, and by Git again once it comes back', async () => {
    const chatWorktreePath = join(tempDir, 'saved-chat-workspace')
    mkdirSync(chatWorktreePath)
    const store = fixtureWithSavedWorkspace(chatWorktreePath)
    mocks.readGraph.mockResolvedValue([row(repo.path, true), row(worktreePath, false)])
    const move = await moveRepo()
    try {
      await expect(resolveRegisteredWorktreePath(chatWorktreePath, store)).resolves.toBe(
        chatWorktreePath
      )
      await expect(resolveRegisteredWorktreePath(worktreePath, store)).rejects.toThrow(
        'Access denied: unknown repository or worktree path'
      )
    } finally {
      move.cleanup()
    }
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).resolves.toBe(worktreePath)
  })

  it('uses the saved workspaces when the move commits while the distro is being checked', async () => {
    const chatWorktreePath = join(tempDir, 'saved-chat-workspace')
    mkdirSync(chatWorktreePath)
    const store = fixtureWithSavedWorkspace(chatWorktreePath)
    mocks.readGraph.mockResolvedValue([row(repo.path, true), row(worktreePath, false)])
    let undoMove = (): void => {}
    mocks.duringDistroCheck = async () => {
      undoMove = (await moveRepo()).cleanup
    }
    try {
      await expect(resolveRegisteredWorktreePath(chatWorktreePath, store)).resolves.toBe(
        chatWorktreePath
      )
    } finally {
      mocks.duringDistroCheck = null
      undoMove()
    }
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).resolves.toBe(worktreePath)
  })

  it('does not list an ordinary project again for each unknown path beside a moved one', async () => {
    const ordinary: Repo = { ...repo, id: 'ordinary', path: join(tempDir, 'ordinary') }
    const store = { ...fixture(), getRepos: () => [repo, ordinary] }
    mocks.readGraph.mockResolvedValue([row(ordinary.path, true)])
    const move = await moveRepo()
    try {
      // A created worktree that Git doesn't list yet is checked by every rebuild.
      registerCreatedWorktreeRoot(store, ordinary, worktreePath)
      const denied = 'Access denied: unknown repository or worktree path'
      await expect(resolveRegisteredWorktreePath(join(tempDir, 'a'), store)).rejects.toThrow(denied)
      mocks.readGraph.mockClear()
      await expect(resolveRegisteredWorktreePath(join(tempDir, 'b'), store)).rejects.toThrow(denied)
      expect(mocks.readGraph).not.toHaveBeenCalled()
    } finally {
      move.cleanup()
    }
  })

  it('treats a confirmed non-repo as a complete listing and does not rescan on every miss', async () => {
    const store = fixture()
    mocks.readGraph.mockRejectedValue(new Error('fatal: not a git repository'))

    await expect(resolveRegisteredWorktreePath(worktreePath, store)).rejects.toThrow(
      'Access denied: unknown repository or worktree path'
    )
    const scans = mocks.readGraph.mock.calls.length
    await expect(resolveRegisteredWorktreePath(worktreePath, store)).rejects.toThrow(
      'Access denied: unknown repository or worktree path'
    )
    expect(mocks.readGraph).toHaveBeenCalledTimes(scans)
  })
})
