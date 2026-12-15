import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handleMock, subscribeMock, resolveLocalFileMock, statMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  subscribeMock: vi.fn(),
  resolveLocalFileMock: vi.fn(),
  statMock: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: { handle: handleMock },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, stat: statMock }
})
vi.mock('../watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: subscribeMock,
  disposeWatcherProcess: vi.fn(),
  setSharedWatcherDeliveryStallListener: vi.fn()
}))
vi.mock('../access/local-file-access-resolution', () => ({
  resolveLocalFileRequestPath: resolveLocalFileMock
}))

import { isSafeLocalDocumentPathText } from '../../../../shared/file-access/windows-path-access'
import { registerFilesystemWatcherHandlers } from './filesystem-watcher-handlers'
import { closeAllWatchers } from './filesystem-watcher-shutdown'
import {
  closeLocalWatcherForWorktreePath,
  forgetLocalWatcherRemovalSnapshot,
  restoreLocalWatcherAfterFailedRemoval,
  rewatchLocalRootAfterRemount
} from './filesystem-watcher-local-removal'
import { isSafeLocalDocumentWatchPath } from './filesystem-watcher-paths'
import { WatcherChildCapacityError } from '../watcher-process/child-lifecycle/parcel-watcher-child-registry'
import { WatcherProcessFailure } from '../watcher-process/parcel-watcher-process-failure'
import {
  startShallowDirectoryWatcher,
  startShallowWatcher
} from '../watcher-process/native-subscriptions/parcel-watcher-shallow-subscription'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'

type WatchCallback = (err: Error | null, events: { type: string; path: string }[]) => void
type Handler = (event: unknown, args: unknown) => unknown

const isWin = process.platform === 'win32'
const rootDrive = isWin ? 'C:\\' : '/'
const repoDir = isWin ? 'C:\\repo' : '/repo'
const siblingDir = isWin ? 'C:\\repo-other' : '/repo-other'
const docInIgnored = join(repoDir, 'node_modules', 'pkg', 'note.md')
const docInSibling = join(siblingDir, 'note.md')
const docInDriveRoot = join(rootDrive, 'root-note.md')

function makeSender(id: number) {
  return { id, isDestroyed: () => false, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}

const fakeStore = partialRuntimeStore()

describe('local single-document shallow watches', () => {
  const handlers = new Map<string, Handler>()
  const unsubscribes: ReturnType<typeof vi.fn>[] = []
  const callbacks: WatchCallback[] = []

  beforeEach(async () => {
    vi.useFakeTimers()
    handlers.clear()
    unsubscribes.length = 0
    callbacks.length = 0
    handleMock.mockReset().mockImplementation((ch: string, fn: Handler) => {
      handlers.set(ch, fn)
    })
    statMock.mockReset().mockResolvedValue({ isDirectory: () => true })
    resolveLocalFileMock.mockReset().mockImplementation(async (p: string) => p)
    subscribeMock.mockReset().mockImplementation(async (_dir: string, cb: WatchCallback) => {
      callbacks.push(cb)
      const unsub = vi.fn().mockResolvedValue(undefined)
      unsubscribes.push(unsub)
      return { unsubscribe: unsub }
    })
    registerFilesystemWatcherHandlers(fakeStore)
    await closeAllWatchers()
  })

  afterEach(async () => {
    await closeAllWatchers()
    vi.useRealTimers()
  })

  const watch = (sender: ReturnType<typeof makeSender>, args: Record<string, unknown>) =>
    handlers.get('fs:watchWorktree')!({ sender }, args)
  const unwatch = (sender: ReturnType<typeof makeSender>, args: Record<string, unknown>) =>
    handlers.get('fs:unwatchWorktree')!({ sender }, args)

  it('rejects unsafe raw/resolved paths and restricts access scope', async () => {
    // Pure text checks cover both POSIX and Windows flavors regardless of host OS.
    expect(isSafeLocalDocumentPathText('/tmp/a\\b.md', 'posix')).toBe(true)
    expect(isSafeLocalDocumentPathText('/\\note.md', 'posix')).toBe(true)
    expect(isSafeLocalDocumentPathText('/a.md', 'posix')).toBe(true)
    expect(isSafeLocalDocumentPathText('C:\\root.md', 'windows')).toBe(true)
    for (const bad of [
      '',
      'relative.md',
      '/',
      '/dir/',
      '/dir/..',
      '/dir/.',
      '/dir/\0a.md',
      '\\\\server\\share\\a.md',
      '//server/share/a.md',
      '\\\\?\\C:\\a.md',
      '\\\\.\\COM1',
      '\\\\wsl.localhost\\Ubuntu\\a.md',
      '\\\\wsl$\\Ubuntu\\a.md'
    ]) {
      expect(isSafeLocalDocumentPathText(bad)).toBe(false)
    }
    for (const badWin of [
      'C:\\',
      'C:rel.md',
      'C:\\CON.txt',
      'C:\\dir\\nul',
      'C:\\dir\\COM1\\a.md',
      'C:\\dir\\LPT\u00B9.md',
      'C:\\dir\\..'
    ]) {
      expect(isSafeLocalDocumentPathText(badWin, 'windows')).toBe(false)
    }
    expect(isSafeLocalDocumentWatchPath(docInDriveRoot)).toBe(true)
    expect(isSafeLocalDocumentWatchPath(rootDrive)).toBe(false)

    const sender = makeSender(1)
    // Unsafe raw spelling rejected before calling resolveLocalFileRequestPath.
    await expect(
      watch(sender, { worktreePath: repoDir, documentPath: '\\\\server\\share\\x.md' })
    ).rejects.toThrow()
    expect(resolveLocalFileMock).not.toHaveBeenCalled()

    // Unsafe resolved spelling (e.g. symlink target) rejected before subscribing.
    resolveLocalFileMock.mockResolvedValueOnce('\\\\server\\share\\secret.md')
    await expect(
      watch(sender, { worktreePath: repoDir, documentPath: docInIgnored })
    ).rejects.toThrow()
    expect(subscribeMock).not.toHaveBeenCalled()

    // Non-user-file access kinds downgrade to project-root undefined; user-file passes through.
    await watch(sender, {
      worktreePath: repoDir,
      documentPath: docInIgnored,
      access: { kind: 'chat-image' }
    })
    expect(resolveLocalFileMock).toHaveBeenLastCalledWith(docInIgnored, undefined, fakeStore)

    await watch(sender, {
      worktreePath: repoDir,
      documentPath: docInSibling,
      access: { kind: 'user-file' }
    })
    expect(resolveLocalFileMock).toHaveBeenLastCalledWith(
      docInSibling,
      { kind: 'user-file' },
      fakeStore
    )

    // Missing store refuses document watch.
    registerFilesystemWatcherHandlers()
    await expect(
      watch(sender, { worktreePath: repoDir, documentPath: docInIgnored })
    ).rejects.toThrow()

    // Real symlink pointing to an unsafe UNC path is rejected even under user-file access.
    if (!isWin) {
      vi.useRealTimers()
      registerFilesystemWatcherHandlers(fakeStore)
      const dir = await mkdtemp(join(tmpdir(), 'orca-doc-link-'))
      const linkPath = join(dir, 'evil-link')
      await symlink('//attacker/share/secret', linkPath)
      resolveLocalFileMock.mockClear()
      try {
        await expect(
          watch(sender, {
            worktreePath: dir,
            documentPath: join(linkPath, 'note.md'),
            access: { kind: 'user-file' }
          })
        ).rejects.toThrow()
        expect(resolveLocalFileMock).not.toHaveBeenCalled()
      } finally {
        await rm(dir, { recursive: true, force: true })
        vi.useFakeTimers()
      }
    }
  })

  it('allows drive-root parents only for shallow document watches and shares/releases immediately', async () => {
    const s1 = makeSender(1)
    const s2 = makeSender(2)

    // Recursive watch on drive root stays refused.
    expect(await watch(s1, { worktreePath: rootDrive })).toBe('unavailable')
    expect(subscribeMock).not.toHaveBeenCalled()

    // Recursive watch on a parent directory and shallow document watch inside it use distinct keys.
    expect(await watch(s1, { worktreePath: repoDir })).toBe('watching')
    expect(
      await watch(s1, {
        worktreePath: repoDir,
        documentPath: join(repoDir, 'a.md')
      })
    ).toBe('watching')
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    unwatch(s1, { worktreePath: repoDir, documentPath: join(repoDir, 'a.md') })
    await Promise.resolve()
    expect(unsubscribes[1]).toHaveBeenCalledTimes(1)
    expect(unsubscribes[0]).not.toHaveBeenCalled()

    // Shallow document watch in drive root succeeds with shallow mode and [basename] only.
    expect(
      await watch(s1, {
        worktreePath: rootDrive,
        documentPath: docInDriveRoot,
        access: { kind: 'user-file' }
      })
    ).toBe('watching')
    expect(subscribeMock).toHaveBeenCalledTimes(3)
    const [watchedDir, , opts] = subscribeMock.mock.calls[2]
    expect(watchedDir).toBe(rootDrive)
    expect(opts).toMatchObject({ mode: 'shallow', include: ['root-note.md'] })
    expect(opts.ignore).toBeUndefined()

    // Second sender shares the same physical subscription; both receive documentPath payloads.
    expect(
      await watch(s2, {
        worktreePath: rootDrive,
        documentPath: docInDriveRoot,
        access: { kind: 'user-file' }
      })
    ).toBe('watching')
    expect(subscribeMock).toHaveBeenCalledTimes(3)

    callbacks[2](null, [{ type: 'update', path: docInDriveRoot }])
    await vi.advanceTimersByTimeAsync(200)
    for (const sender of [s1, s2]) {
      expect(sender.send).toHaveBeenCalledWith(
        'fs:changed',
        expect.objectContaining({
          worktreePath: rootDrive,
          documentPath: docInDriveRoot,
          events: [expect.objectContaining({ kind: 'update', absolutePath: docInDriveRoot })]
        })
      )
    }

    // First unwatch keeps subscription alive; last unwatch releases immediately without 30s grace.
    unwatch(s1, { worktreePath: rootDrive, documentPath: docInDriveRoot })
    expect(unsubscribes[2]).not.toHaveBeenCalled()

    callbacks[2](null, [{ type: 'update', path: docInDriveRoot }])
    const handedOver = unwatch(s2, {
      worktreePath: rootDrive,
      documentPath: docInDriveRoot,
      handOver: true
    })
    expect(handedOver).toEqual({
      worktreePath: rootDrive,
      documentPath: docInDriveRoot,
      events: [{ kind: 'update', absolutePath: docInDriveRoot }]
    })
    await Promise.resolve()
    expect(unsubscribes[2]).toHaveBeenCalledTimes(1)
  })

  it('closes, restores, forgets, and remounts only documents under the affected tree', async () => {
    const sender = makeSender(1)
    await watch(sender, { worktreePath: repoDir, documentPath: docInIgnored })
    await watch(sender, {
      worktreePath: siblingDir,
      documentPath: docInSibling,
      access: { kind: 'user-file' }
    })
    expect(subscribeMock).toHaveBeenCalledTimes(2)

    await closeLocalWatcherForWorktreePath(repoDir)
    expect(unsubscribes[0]).toHaveBeenCalledTimes(1)
    expect(unsubscribes[1]).not.toHaveBeenCalled()

    sender.send.mockClear()
    await restoreLocalWatcherAfterFailedRemoval(repoDir)
    expect(subscribeMock).toHaveBeenCalledTimes(3)
    expect(sender.send).toHaveBeenCalledWith('fs:changed', {
      worktreePath: join(repoDir, 'node_modules', 'pkg'),
      documentPath: docInIgnored,
      events: [{ kind: 'overflow', absolutePath: docInIgnored }],
      resync: true
    })

    // Remount rewatches document watches under repoDir while leaving siblingDir untouched.
    sender.send.mockClear()
    await rewatchLocalRootAfterRemount(repoDir)
    await Promise.resolve()
    await Promise.resolve()
    expect(unsubscribes[2]).toHaveBeenCalledTimes(1)
    expect(unsubscribes[1]).not.toHaveBeenCalled()

    // Dot-dot worktree paths still match and close document watches under the normalized tree.
    await watch(sender, { worktreePath: repoDir, documentPath: docInIgnored })
    const unsubBeforeDotDot = unsubscribes.at(-1)!
    await closeLocalWatcherForWorktreePath(join(repoDir, 'sub', '..'))
    expect(unsubBeforeDotDot).toHaveBeenCalledTimes(1)

    // Forget clears suspended snapshot so a subsequent restore does not re-subscribe.
    forgetLocalWatcherRemovalSnapshot(repoDir)
    const callsBeforeForgetRestore = subscribeMock.mock.calls.length
    await restoreLocalWatcherAfterFailedRemoval(repoDir)
    expect(subscribeMock).toHaveBeenCalledTimes(callsBeforeForgetRestore)
  })

  it('cancels in-flight auth cleanly on concurrent unwatch or shutdown and recovers crash fuse on WSL worktreePath', async () => {
    const sender = makeSender(1)
    const deferAuth = () => {
      let release!: (resolved: string) => void
      let reject!: (err: Error) => void
      let entered!: () => void
      const ready = new Promise<void>((r) => (entered = r))
      resolveLocalFileMock.mockImplementationOnce(() => {
        entered()
        return new Promise<string>((res, rej) => {
          release = res
          reject = rej
        })
      })
      return { ready, release: (p: string) => release(p), reject: (e: Error) => reject(e) }
    }

    const first = deferAuth()
    const pendingWatch = watch(sender, {
      worktreePath: repoDir,
      documentPath: docInIgnored
    })
    await first.ready
    unwatch(sender, { worktreePath: repoDir, documentPath: docInIgnored })
    first.release(docInIgnored)
    expect(await pendingWatch).toBe('unavailable')
    expect(subscribeMock).not.toHaveBeenCalled()

    // Shutdown racing with pending auth must neither reopen localWatchersClosed nor subscribe.
    const second = deferAuth()
    const pendingShutdownWatch = watch(sender, {
      worktreePath: repoDir,
      documentPath: docInIgnored
    })
    await second.ready
    await closeAllWatchers()
    second.release(docInIgnored)
    expect(await pendingShutdownWatch).toBe('unavailable')
    expect(watcherLifecycleState.localWatchersClosed).toBe(true)
    expect(subscribeMock).not.toHaveBeenCalled()

    // Removal racing with pending auth cancels pre-auth request without snapshotting it for failed-removal restore.
    const third = deferAuth()
    const pendingRemovalWatch = watch(sender, {
      worktreePath: repoDir,
      documentPath: docInIgnored
    })
    await third.ready
    await closeLocalWatcherForWorktreePath(repoDir)
    third.reject(new Error('Access denied'))
    await expect(pendingRemovalWatch).rejects.toThrow('Access denied')
    await restoreLocalWatcherAfterFailedRemoval(repoDir)
    expect(subscribeMock).not.toHaveBeenCalled()

    // Crash fuse on a local document opened from a WSL worktree schedules cooldown retry, not unavailable.
    subscribeMock.mockRejectedValueOnce(
      new WatcherProcessFailure('watcher unavailable', 'supervisor', 'process_unavailable')
    )
    expect(
      await watch(sender, {
        worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
        documentPath: docInIgnored,
        access: { kind: 'user-file' }
      })
    ).toBe('deferred')
  })

  it('isolates capacity retry and pause notifications to the single document path', async () => {
    subscribeMock.mockRejectedValueOnce(new WatcherChildCapacityError())
    const sender = makeSender(1)
    const result = await watch(sender, { worktreePath: repoDir, documentPath: docInIgnored })
    expect(result).toBe('deferred')
    expect(sender.send).toHaveBeenCalledWith('fs:watchPaused', {
      worktreePath: docInIgnored,
      paused: true
    })
    expect(sender.send).not.toHaveBeenCalledWith('fs:watchPaused', {
      worktreePath: repoDir,
      paused: true
    })
  })

  it('delivers real in-place writes, atomic renames, and deletes while ignoring siblings', async () => {
    vi.useRealTimers()
    const dir = await mkdtemp(join(tmpdir(), 'orca-doc-watch-'))
    const target = join(dir, 'target.md')
    const sibling = join(dir, 'sibling.md')
    const staging = join(dir, 'target.md.tmp')
    await writeFile(target, 'v1')
    await writeFile(sibling, 's1')

    const seen: { type: string; path: string }[] = []
    const sub = startShallowWatcher(
      dir,
      ['target.md'],
      (events) => seen.push(...events),
      () => {}
    )
    const waitForSeen = async (
      events: readonly { type: string; path: string }[],
      expectedPath: string
    ): Promise<void> => {
      await vi.waitFor(
        () => {
          expect(events.some((e) => e.path === expectedPath)).toBe(true)
        },
        { timeout: 4_000, interval: 25 }
      )
    }

    try {
      // ast-grep-ignore: test-no-real-time-wait -- OS fs.watch needs brief settle pauses so inotify does not coalesce adjacent disk mutations
      const settleOsWatcher = () => new Promise((r) => setTimeout(r, 80))
      await settleOsWatcher()
      await writeFile(sibling, 's2')
      await writeFile(target, 'v2-inplace')
      await waitForSeen(seen, target)
      expect(seen.every((e) => e.path === target)).toBe(true)

      await settleOsWatcher()
      seen.length = 0
      await writeFile(staging, 'v3-atomic')
      await rename(staging, target)
      await waitForSeen(seen, target)
      expect(seen.every((e) => e.path === target)).toBe(true)

      await settleOsWatcher()
      seen.length = 0
      await unlink(target)
      await waitForSeen(seen, target)
      // Node directory shallow watcher reports update on delete on Linux/Windows; macOS file watcher reports delete.
      expect(['update', 'delete']).toContain(seen[0].type)

      // Windows case-folded shallow directory matching accepts NTFS casing differences.
      const upper = join(dir, 'README.md')
      await writeFile(upper, 'v1')
      const winSeen: { type: string; path: string }[] = []
      const winSub = startShallowDirectoryWatcher(
        dir,
        ['readme.md'],
        (events) => winSeen.push(...events),
        () => {},
        'win32'
      )
      try {
        await settleOsWatcher()
        await writeFile(upper, 'v2')
        await waitForSeen(winSeen, join(dir, 'readme.md'))
      } finally {
        await winSub.unsubscribe()
      }
    } finally {
      await sub.unsubscribe()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
