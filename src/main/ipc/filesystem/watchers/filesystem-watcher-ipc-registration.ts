import type { FsChangedPayload } from '../../../../shared/file-watch/filesystem-change-event'
import type { WatchWorktreeResult } from '../../../../shared/file-watch/watch-worktree-result'
import { extractUncShareHost } from '../../../../shared/file-access/unc-host'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { isDeviceNamespacePath, isNetworkSharePath } from '../access/automatic-load-path-text'
import { isApprovedUncHost } from '../access/unc-host-approval'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import type * as FilesystemWatcherLocalSubscription from './filesystem-watcher-local-subscription'

export type WatchUncSettingsStore = {
  getSettings: () => { allowedUncHosts?: readonly string[] }
}

export type RegisterFilesystemWatcherHandlersOptions = {
  /** True only when IPC arrives via main's trusted backend forwarder (never direct renderer IPC). */
  trustForwardedSessionUncHosts?: boolean
}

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
  store?: WatchUncSettingsStore,
  options?: RegisterFilesystemWatcherHandlersOptions
): void {
  ipc.handle(
    'fs:watchWorktree',
    async (
      event,
      args: {
        worktreePath: string
        connectionId?: string
        sessionApprovedUncHosts?: readonly string[]
      }
    ): Promise<WatchWorktreeResult | undefined> => {
      // Remote workspaces watch through runtime streams; local IPC has no SSH filesystem transport.
      if (args.connectionId) {
        return undefined
      }
      // Refuse device-namespace and unapproved UNC paths before stat/native watch can initiate network contact.
      if (isDeviceNamespacePath(args.worktreePath)) {
        return 'unavailable'
      }
      if (isNetworkSharePath(args.worktreePath)) {
        const host = extractUncShareHost(args.worktreePath)
        const allowedUncHosts = store?.getSettings().allowedUncHosts
        const forwardedSessionHosts = options?.trustForwardedSessionUncHosts
          ? args.sessionApprovedUncHosts
          : undefined
        if (
          !host ||
          (!isApprovedUncHost(host, allowedUncHosts) &&
            !isApprovedUncHost(host, forwardedSessionHosts))
        ) {
          return 'unavailable'
        }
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
