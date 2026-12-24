import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  FILE_WATCH_CHANNELS,
  FILESYSTEM_WATCHER_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import type { Store } from '../persistence/loading-store/store'
import { disposeWatcherProcessAndWait } from '../ipc/filesystem/watcher-process/parcel-watcher-process'
import { desktopWorktreeWatcherRemoval } from '../ipc/filesystem/watchers/filesystem-watcher'
import {
  clearFilesystemChannels,
  registerFilesystemWatcherHandlersOn,
  type FilesystemIpcRegistrar
} from '../ipc/filesystem/watchers/filesystem-watcher-ipc-registration'
import { closeAllWatchers } from '../ipc/filesystem/watchers/filesystem-watcher-shutdown'
import { setWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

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
  registerFilesystemWatcherHandlersOn(registrar, store, { trustForwardedSessionUncHosts: true })
  clearFilesystemChannels(registrar, FILE_WATCH_CHANNELS)
  registerLazyBackendIpcGroup(registrar, FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } =
      await import('../ipc/filesystem/watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
    if (disposed) {
      throw new Error('Backend filesystem IPC handlers disposed while loading file watch')
    }
  })

  return () => {
    if (shutdown) {
      return shutdown
    }
    disposed = true
    clearFilesystemChannels(registrar, BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)
    setWorktreeWatcherRemoval(null)
    // Terminate the shared watcher helper alongside root/file teardown so a stuck helper
    // cannot wait 60s on individual unsubscribes and miss the backend's 15s stop deadline.
    shutdown = (async () => {
      const stopHelper = disposeWatcherProcessAndWait()
      const [helperResult] = await Promise.allSettled([stopHelper, closeAllWatchers()])
      if (helperResult.status === 'rejected') {
        throw helperResult.reason
      }
    })()
    return shutdown
  }
}
