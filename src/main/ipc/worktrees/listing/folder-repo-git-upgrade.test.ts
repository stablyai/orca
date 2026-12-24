import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { inspectFolderToGitConversion } = vi.hoisted(() => ({
  inspectFolderToGitConversion: vi.fn()
}))

vi.mock('../../../workspaces/catalog/folder-repo-git-conversion', () => ({
  inspectFolderToGitConversion
}))
vi.mock('../worktree-change-notifications', () => ({ notifyWorktreesChanged: vi.fn() }))
vi.mock('../../repos/repos-changed-notification', () => ({ notifyReposChanged: vi.fn() }))
vi.mock('../removal/registered-worktree-roots-cache', () => ({
  invalidateAuthorizedRootsCache: vi.fn()
}))
vi.mock('../../../workspaces/creation/worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: vi.fn(async () => {})
}))

import {
  startFolderRepoGitUpgradeWatch,
  stopFolderRepoGitUpgradeWatch
} from './folder-repo-git-upgrade'

const POLL_MS = 10
const OWNERSHIP_ERROR = 'Git detected dubious ownership in repository'

describe('folder repo git upgrade watch', () => {
  let root: string

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    inspectFolderToGitConversion.mockReset()
    root = await mkdtemp(join(tmpdir(), 'folder-repo-upgrade-'))
  })

  afterEach(async () => {
    stopFolderRepoGitUpgradeWatch()
    vi.useRealTimers()
    await rm(root, { recursive: true, force: true })
  })

  it('backs off re-probing a Git-refused folder and upgrades it once trusted', async () => {
    const repoPath = join(root, 'project')
    await mkdir(join(repoPath, '.git'), { recursive: true })
    const repo: Repo = {
      id: 'folder-repo',
      path: repoPath,
      displayName: 'project',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const updateRepo = vi.fn((_target: Repo, updates: Partial<Repo>) =>
      Object.assign(repo, updates)
    )
    const getRepos = vi.fn(() => [repo])
    const store = {
      getRepos,
      getRepo: () => repo,
      updateRepo,
      getAllWorktreeMeta: () => ({})
    }
    const window = {
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      webContents: { send: vi.fn() }
    }
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: null,
      ownershipError: OWNERSHIP_ERROR
    })

    startFolderRepoGitUpgradeWatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only reads repos/meta and calls updateRepo.
      store as unknown as Store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only checks destroyed/visible state and forwards it to mocked notifiers.
      window as unknown as BrowserWindow,
      { pollIntervalMs: POLL_MS, idlePollIntervalMs: POLL_MS }
    )
    await vi.waitFor(() => expect(inspectFolderToGitConversion).toHaveBeenCalledTimes(1))

    // Poll ticks inside the backoff window spawn no further Git probes.
    const pollsBeforeBackoff = getRepos.mock.calls.length
    await vi.waitFor(() =>
      expect(getRepos.mock.calls.length).toBeGreaterThanOrEqual(pollsBeforeBackoff + 5)
    )
    expect(inspectFolderToGitConversion).toHaveBeenCalledTimes(1)

    // Trusting the repo leaves .git untouched; the probe after the window upgrades it.
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: { updates: { folderUpgradeGitRootPath: repoPath }, rootSpellingMatches: true }
    })
    vi.advanceTimersByTime(2 * 60_000)
    await vi.waitFor(() =>
      expect(updateRepo).toHaveBeenCalledWith(repo, {
        kind: 'git',
        folderUpgradeGitRootPath: repoPath,
        externalWorktreeVisibility: 'hide'
      })
    )
    expect(inspectFolderToGitConversion).toHaveBeenCalledTimes(2)
  })

  it('upgrades a Folder project with no window, as on a headless serve host', async () => {
    const repoPath = join(root, 'served')
    await mkdir(join(repoPath, '.git'), { recursive: true })
    const repo: Repo = {
      id: 'served-repo',
      path: repoPath,
      displayName: 'served',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const updateRepo = vi.fn((_target: Repo, updates: Partial<Repo>) =>
      Object.assign(repo, updates)
    )
    const store = {
      getRepos: () => [repo],
      getRepo: () => repo,
      updateRepo,
      getAllWorktreeMeta: () => ({})
    }
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: { updates: { folderUpgradeGitRootPath: repoPath }, rootSpellingMatches: true }
    })

    startFolderRepoGitUpgradeWatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only reads repos/meta and calls updateRepo.
      store as unknown as Store,
      null,
      { pollIntervalMs: POLL_MS, idlePollIntervalMs: POLL_MS }
    )
    await vi.waitFor(() =>
      expect(updateRepo).toHaveBeenCalledWith(repo, {
        kind: 'git',
        folderUpgradeGitRootPath: repoPath,
        externalWorktreeVisibility: 'hide'
      })
    )
  })

  it('keeps upgrading on a headless host after an attached desktop window closes', async () => {
    const repoPath = join(root, 'served-after-close')
    await mkdir(join(repoPath, '.git'), { recursive: true })
    const repo: Repo = {
      id: 'served-after-close',
      path: repoPath,
      displayName: 'served-after-close',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const updateRepo = vi.fn((_target: Repo, updates: Partial<Repo>) =>
      Object.assign(repo, updates)
    )
    const store = {
      getRepos: () => [repo],
      getRepo: () => repo,
      updateRepo,
      getAllWorktreeMeta: () => ({})
    }
    let destroyed = false
    const window = {
      isDestroyed: () => destroyed,
      isVisible: () => true,
      isMinimized: () => false,
      webContents: { send: vi.fn() }
    }
    // A refused owner backs off for two minutes instead of caching the marker, so the retry is deterministic.
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: null,
      ownershipError: OWNERSHIP_ERROR
    })
    const options = { pollIntervalMs: POLL_MS, idlePollIntervalMs: POLL_MS }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only reads repos/meta and calls updateRepo.
    startFolderRepoGitUpgradeWatch(store as unknown as Store, null, options)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only checks destroyed/visible state and forwards it to mocked notifiers.
    startFolderRepoGitUpgradeWatch(
      store as unknown as Store,
      window as unknown as BrowserWindow,
      options
    )
    await vi.waitFor(() => expect(inspectFolderToGitConversion).toHaveBeenCalled())

    destroyed = true
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: { updates: { folderUpgradeGitRootPath: repoPath }, rootSpellingMatches: true }
    })
    vi.advanceTimersByTime(2 * 60_000)
    await vi.waitFor(() =>
      expect(updateRepo).toHaveBeenCalledWith(repo, expect.objectContaining({ kind: 'git' }))
    )
  })

  it('keeps polling on a headless host when its attached window is hidden, then closed', async () => {
    const repoPath = join(root, 'served-hidden')
    await mkdir(join(repoPath, '.git'), { recursive: true })
    const repo: Repo = {
      id: 'served-hidden',
      path: repoPath,
      displayName: 'served-hidden',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const updateRepo = vi.fn((_target: Repo, updates: Partial<Repo>) =>
      Object.assign(repo, updates)
    )
    const store = {
      getRepos: vi.fn(() => [repo]),
      getRepo: () => repo,
      updateRepo,
      getAllWorktreeMeta: () => ({})
    }
    let visible = true
    let destroyed = false
    const window = {
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      isMinimized: () => false,
      webContents: { send: vi.fn() }
    }
    // A refused owner backs off for two minutes instead of caching the marker, so the retry is deterministic.
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: null,
      ownershipError: OWNERSHIP_ERROR
    })
    const options = { pollIntervalMs: POLL_MS, idlePollIntervalMs: POLL_MS }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only reads repos/meta and calls updateRepo.
    startFolderRepoGitUpgradeWatch(store as unknown as Store, null, options)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only checks destroyed/visible state and forwards it to mocked notifiers.
    startFolderRepoGitUpgradeWatch(
      store as unknown as Store,
      window as unknown as BrowserWindow,
      options
    )
    await vi.waitFor(() => expect(inspectFolderToGitConversion).toHaveBeenCalled())

    visible = false
    // A desktop watch parks here; a headless one keeps polling.
    const pollsBeforeHide = store.getRepos.mock.calls.length
    await vi.waitFor(() =>
      expect(store.getRepos.mock.calls.length).toBeGreaterThan(pollsBeforeHide + 2)
    )
    destroyed = true
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: { updates: { folderUpgradeGitRootPath: repoPath }, rootSpellingMatches: true }
    })
    vi.advanceTimersByTime(2 * 60_000)
    await vi.waitFor(() =>
      expect(updateRepo).toHaveBeenCalledWith(repo, expect.objectContaining({ kind: 'git' }))
    )
  })

  it('resumes a watch parked on a hidden window when a headless start arrives', async () => {
    const repoPath = join(root, 'parked-then-headless')
    await mkdir(join(repoPath, '.git'), { recursive: true })
    const repo: Repo = {
      id: 'parked-then-headless',
      path: repoPath,
      displayName: 'parked-then-headless',
      badgeColor: '#000000',
      addedAt: 0,
      kind: 'folder'
    }
    const updateRepo = vi.fn((_target: Repo, updates: Partial<Repo>) =>
      Object.assign(repo, updates)
    )
    const store = {
      getRepos: vi.fn(() => [repo]),
      getRepo: () => repo,
      updateRepo,
      getAllWorktreeMeta: () => ({})
    }
    let visible = true
    const window = {
      isDestroyed: () => false,
      isVisible: vi.fn(() => visible),
      isMinimized: () => false,
      webContents: { send: vi.fn() }
    }
    // A refused owner backs off for two minutes instead of caching the marker, so the retry is deterministic.
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: null,
      ownershipError: OWNERSHIP_ERROR
    })
    const options = { pollIntervalMs: POLL_MS, idlePollIntervalMs: POLL_MS }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only reads repos/meta and calls updateRepo.
    startFolderRepoGitUpgradeWatch(
      store as unknown as Store,
      window as unknown as BrowserWindow,
      options
    )
    await vi.waitFor(() => expect(inspectFolderToGitConversion).toHaveBeenCalled())

    // A desktop watch parks once it sees the window hidden.
    visible = false
    const checksBeforeHide = window.isVisible.mock.calls.length
    await vi.waitFor(() =>
      expect(window.isVisible.mock.calls.length).toBeGreaterThan(checksBeforeHide)
    )
    inspectFolderToGitConversion.mockResolvedValue({
      conversion: { updates: { folderUpgradeGitRootPath: repoPath }, rootSpellingMatches: true }
    })
    vi.advanceTimersByTime(2 * 60_000)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the poller only reads repos/meta and calls updateRepo.
    startFolderRepoGitUpgradeWatch(store as unknown as Store, null, options)
    await vi.waitFor(() =>
      expect(updateRepo).toHaveBeenCalledWith(repo, expect.objectContaining({ kind: 'git' }))
    )
  })
})
