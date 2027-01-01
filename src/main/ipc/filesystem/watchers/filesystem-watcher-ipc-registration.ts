import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import type { WatchWorktreeResult } from '#shared/file-watch/watch-worktree-result'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { watcherLifecycleState } from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'
import {
  canWatchWorkspaceRoot,
  type WatchedRootCatalog
} from '../../../filesystem/local-watchers/standalone-terminal-root'
import type * as FilesystemWatcherLocalSubscription from './filesystem-watcher-local-subscription'

export type FilesystemIpcRegistrar = IpcHandleRegistrar & {
  removeHandler?: (channel: string) => void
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
export function registerFilesystemWatcherHandlersOn(
  ipc: IpcHandleRegistrar,
  store: WatchedRootCatalog
): void {
  watcherLifecycleState.canWatchRoot = (rootPath) => canWatchWorkspaceRoot(store, rootPath)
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
      localSubscriptionModule ??= await import('./filesystem-watcher-local-subscription')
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
