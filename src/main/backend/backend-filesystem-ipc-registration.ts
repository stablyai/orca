import type { FsChangedPayload } from '../../shared/file-watch/filesystem-change-event'
import type { WatchWorktreeResult } from '../../shared/file-watch/watch-worktree-result'
import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  FILE_WATCH_CHANNELS,
  FILESYSTEM_WATCHER_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import { watcherLifecycleState } from '../ipc/filesystem/watchers/filesystem-watcher-lifecycle-state'
import type * as FilesystemWatcherLocalSubscription from '../ipc/filesystem/watchers/filesystem-watcher-local-subscription'
import { desktopWorktreeWatcherRemoval } from '../ipc/filesystem/watchers/filesystem-watcher'
import { closeAllWatchers } from '../ipc/filesystem/watchers/filesystem-watcher-shutdown'
import { setWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

export type FilesystemIpcRegistrar = IpcHandleRegistrar & {
  removeHandler?: (channel: string) => void
}

export type LazyFilesystemGroupRegistrar = (
  channels: readonly string[],
  load: (ipc: IpcHandleRegistrar) => Promise<void>
) => void

export type FilesystemGroupRegistrationOptions = {
  registrar: FilesystemIpcRegistrar
  registerLazy: LazyFilesystemGroupRegistrar
}

export function clearFilesystemChannels(
  registrar: FilesystemIpcRegistrar,
  channels: readonly string[]
): void {
  for (const channel of channels) {
    registrar.removeHandler?.(channel)
  }
}

let localSubscriptionModule: typeof FilesystemWatcherLocalSubscription | null = null

/** Registers root folder watch IPC handlers on either Electron `ipcMain` or the backend registrar. */
export function registerFilesystemWatcherHandlersOn(ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'fs:watchWorktree',
    async (
      event,
      args: { worktreePath: string; connectionId?: string }
    ): Promise<WatchWorktreeResult | undefined> => {
      // Remote workspaces watch through runtime streams; local IPC has no SSH filesystem transport.
      if (args.connectionId) {
        return undefined
      }
      // Reopen for post-shutdown attachment; older callers retain the retired generation.
      watcherLifecycleState.localWatchersClosed = false
      localSubscriptionModule ??=
        await import('../ipc/filesystem/watchers/filesystem-watcher-local-subscription')
      await localSubscriptionModule.subscribeLocalWatcher(args.worktreePath, event.sender)
      // Why: an unwatchable or capacity-deferred root resolves the same way, so callers that hand off coverage need the outcome.
      return localSubscriptionModule.localWatchResultFor(args.worktreePath, event.sender.id)
    }
  )

  ipc.handle(
    'fs:unwatchWorktree',
    (
      event,
      args: { worktreePath: string; connectionId?: string; handOver?: boolean }
    ): FsChangedPayload | undefined => {
      if (args.connectionId) {
        return undefined
      }
      return localSubscriptionModule?.unsubscribeLocalWatcher(
        args.worktreePath,
        event.sender.id,
        args.handOver === true
      )
    }
  )
}

/** Shared lazy registration for single-file watches across default and backend modes. */
export function registerFileWatchGroup(
  store: Store,
  options: FilesystemGroupRegistrationOptions
): void {
  clearFilesystemChannels(options.registrar, FILE_WATCH_CHANNELS)
  options.registerLazy(FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } =
      await import('../ipc/filesystem/watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
  })
}

/** Registers backend-owned root and file watches plus worktree removal hook and shutdown cleanup. */
export function registerBackendFilesystemIpcHandlers(options: {
  registrar: FilesystemIpcRegistrar
  store: Store
}): () => Promise<void> {
  const { registrar, store } = options
  let disposed = false
  let shutdown: Promise<void> | undefined

  setWorktreeWatcherRemoval(desktopWorktreeWatcherRemoval)
  clearFilesystemChannels(registrar, FILESYSTEM_WATCHER_CHANNELS)
  registerFilesystemWatcherHandlersOn(registrar)
  registerFileWatchGroup(store, {
    registrar,
    registerLazy: (channels, load) =>
      registerLazyBackendIpcGroup(registrar, channels, async (ipc) => {
        await load(ipc)
        if (disposed) {
          throw new Error('Backend filesystem IPC handlers disposed while loading file watch')
        }
      })
  })

  return () => {
    if (shutdown) {
      return shutdown
    }
    disposed = true
    clearFilesystemChannels(registrar, BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)
    setWorktreeWatcherRemoval(null)
    shutdown = closeAllWatchers()
    return shutdown
  }
}
