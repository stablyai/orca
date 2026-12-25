import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { dropWorkspacesTheListingInvalidates } from '../../../persistence/restoring-sessions/invalid-workspace-layout-purge'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  disposeWorktreeBaseDirectoryWatchers,
  setWorktreeBaseDirectoryWatcherSyncContext,
  syncWorktreeBaseDirectoryWatchers
} from '../creation/worktree-base-directory-watcher'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'
import { registerWorktreeChangeInvalidator } from '../../../workspaces/catalog/worktree-change-invalidators'
import { invalidateDetectedWorktreeScanCache } from './detected-worktree-scan-cache'
import { closeAllWatchers } from '../../filesystem/watchers/filesystem-watcher-shutdown'
import { registerFilesystemWatcherHandlers } from '../../filesystem/watchers/filesystem-watcher-handlers'
import { rewatchLocalRootAfterRemount } from '../../filesystem/watchers/filesystem-watcher-local-subscription'
import { WatcherProcessFailure } from '../../../filesystem/watcher-process/parcel-watcher-process-failure'

const { subscribeViaWatcherProcess } = vi.hoisted(() => ({
  subscribeViaWatcherProcess: vi.fn(async (_path: string) => ({ unsubscribe: async () => {} }))
}))

vi.mock('electron', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ipcMain: { handle: vi.fn() }
}))

// Keep real filesystem and Git IO. Stub the native watcher child, which is hosted by Electron.
vi.mock('../../filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess,
  disposeWatcherProcess: async () => {},
  setSharedWatcherDeliveryStallListener: () => {}
}))

import { ipcMain } from 'electron'

const git = promisify(execFile)
installRealWorkerThreadChildProcesses()

it('re-lists the repo and resyncs Files when a missing drive appears', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-volume-recovery-')))
  const drive = join(scratch, 'drive')
  const offline = join(scratch, 'offline')
  const mountDirectory = join(scratch, 'mount-directory')
  const repoPath = join(drive, 'project')
  const linkedPath = join(drive, 'linked')
  const folderPath = join(drive, 'folder')
  const racePath = join(scratch, 'disappears-during-subscribe')
  const raceOffline = join(scratch, 'offline-during-subscribe')
  const repo: Repo = {
    id: 'volume-recovery',
    path: repoPath,
    displayName: 'Project',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  const linkedId = composeWorktreeId(repo.id, linkedPath)
  const metadata = {
    [linkedId]: mergeWorktreeMetaForWrite(undefined, { displayName: 'Task' })
  }
  const fixtureStore = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    getProjectHostSetups: () => [],
    getAllWorktreeMeta: () => metadata,
    setWorktreeMeta: (target, updates) => {
      const next = mergeWorktreeMetaForWrite(metadata[target.id], updates)
      metadata[target.id] = next
      return next
    },
    getSettings: () => ({ workspaceDir: join(scratch, 'orca-workspaces') })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture provides the store reads and metadata writes used by this listing.
  const store = fixtureStore as unknown as Store
  const sender = {
    id: 1,
    isDestroyed: () => false,
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The catalog watcher uses only the window lifetime and its WebContents sender in this fixture.
  const mainWindow = { isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow
  const list = () => listDetectedWorktreesForCapturedRepo(store, repo, () => true)
  const stopInvalidation = registerWorktreeChangeInvalidator(invalidateDetectedWorktreeScanCache)
  setWorktreeCatalogRouteResolver(null)
  try {
    await mkdir(repoPath, { recursive: true })
    await git('git', ['init', '-qb', 'outer'], { cwd: scratch })
    await git('git', ['init', '-qb', 'main'], { cwd: repoPath })
    await git(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'seed'
      ],
      { cwd: repoPath }
    )
    await git('git', ['worktree', 'add', '-qb', 'task', linkedPath], { cwd: repoPath })
    await mkdir(folderPath)
    await writeFile(join(repoPath, 'README.md'), 'file on the drive')
    await writeFile(join(linkedPath, 'example.txt'), 'file on the drive')
    await rename(drive, offline)

    const initial = await list()
    expect(initial).toMatchObject({
      authoritative: false,
      source: 'metadata-fallback',
      worktrees: expect.arrayContaining([
        expect.objectContaining({ path: repoPath }),
        expect.objectContaining({ path: linkedPath })
      ])
    })
    const removeWorkspaceSessionStateForWorktrees = vi.fn()
    dropWorkspacesTheListingInvalidates(
      {
        getRepos: () => [repo],
        getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID],
        getWorkspaceSession: () => ({
          activeRepoId: repo.id,
          activeWorktreeId: linkedId,
          activeTabId: null,
          tabsByWorktree: { [linkedId]: [] },
          terminalLayoutsByTabId: {}
        }),
        removeWorkspaceSessionStateForWorktrees
      },
      initial
    )
    expect(removeWorkspaceSessionStateForWorktrees).not.toHaveBeenCalled()

    // An empty mount point can remain visible while the filesystem is offline.
    await mkdir(repoPath, { recursive: true })
    await mkdir(linkedPath)
    invalidateDetectedWorktreeScanCache(repo.id)
    expect(await list()).toMatchObject({ authoritative: false, source: 'metadata-fallback' })
    setWorktreeBaseDirectoryWatcherSyncContext(store, mainWindow, (paths) => {
      void Promise.all([...paths].map(rewatchLocalRootAfterRemount))
    })
    await syncWorktreeBaseDirectoryWatchers(store, mainWindow)
    registerFilesystemWatcherHandlers()
    const filesWatch = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([name]) => name === 'fs:watchWorktree')?.[1]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The captured watch handler only reads sender from the IPC event.
    const request = { sender } as unknown as IpcMainInvokeEvent
    expect(await filesWatch?.(request, { worktreePath: repoPath })).toBe('watching')
    expect(await filesWatch?.(request, { worktreePath: linkedPath })).toBe('watching')
    expect(await filesWatch?.(request, { worktreePath: folderPath })).toBe('deferred')
    expect(await readdir(repoPath)).toEqual([])
    await expect(readdir(folderPath)).rejects.toMatchObject({ code: 'ENOENT' })

    await mkdir(racePath)
    subscribeViaWatcherProcess.mockImplementationOnce(async (path) => {
      await rename(path, raceOffline)
      throw new WatcherProcessFailure('Native subscribe failed', 'subscription', 'subscribe_failed')
    })
    expect(await filesWatch?.(request, { worktreePath: racePath })).toBe('deferred')
    await rename(raceOffline, racePath)
    await rename(drive, mountDirectory)
    await rename(offline, drive)
    await vi.waitFor(
      () => {
        expect(sender.send).toHaveBeenCalledWith('worktrees:changed', { repoId: repo.id })
        for (const worktreePath of [repoPath, linkedPath, folderPath, racePath]) {
          expect(sender.send).toHaveBeenCalledWith('fs:changed', {
            worktreePath,
            events: [{ kind: 'overflow', absolutePath: worktreePath }],
            resync: true
          })
        }
      },
      { timeout: 12_000 }
    )

    expect(await list()).toMatchObject({
      authoritative: true,
      worktrees: expect.arrayContaining([
        expect.objectContaining({ path: repoPath }),
        expect.objectContaining({ path: linkedPath, branch: 'refs/heads/task' })
      ])
    })
    expect(await readdir(repoPath)).toContain('README.md')
    expect(await readdir(linkedPath)).toContain('example.txt')
  } finally {
    await disposeWorktreeBaseDirectoryWatchers()
    await closeAllWatchers()
    stopInvalidation()
    await removeTree(scratch)
  }
})
