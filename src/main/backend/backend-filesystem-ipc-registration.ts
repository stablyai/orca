import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  FILE_WATCH_CHANNELS,
  FILESYSTEM_WATCHER_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemReadAndSearchHandlersOn } from '../ipc/filesystem/reads/filesystem-read-ipc-registration'
import { registerFilesystemGitHandlersOn } from '../ipc/filesystem/source-control/filesystem-git-ipc-registration'
import { disposeWatcherProcessAndWait } from '../ipc/filesystem/watcher-process/parcel-watcher-process'
import { desktopWorktreeWatcherRemoval } from '../ipc/filesystem/watchers/filesystem-watcher'
import {
  clearFilesystemChannels,
  registerFilesystemWatcherHandlersOn,
  type FilesystemIpcRegistrar
} from '../ipc/filesystem/watchers/filesystem-watcher-ipc-registration'
import { closeAllWatchers } from '../ipc/filesystem/watchers/filesystem-watcher-shutdown'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

export type RegisterBackendFilesystemIpcOptions = {
  registrar: FilesystemIpcRegistrar
  store: Store
  runtime?: Pick<OrcaRuntimeService, 'getCommitMessageAgentEnvironmentResolvers'>
}

/** Registers backend-owned root/file watches, read/search/log-tail, and Git handlers plus shutdown cleanup. */
export function registerBackendFilesystemIpcHandlers(
  options: RegisterBackendFilesystemIpcOptions
): () => Promise<void> {
  const { registrar, store, runtime } = options
  let disposed = false
  let localLogTailLoaded = false
  let shutdown: Promise<void> | undefined

  setWorktreeWatcherRemoval(desktopWorktreeWatcherRemoval)
  clearFilesystemChannels(registrar, FILESYSTEM_WATCHER_CHANNELS)
  registerFilesystemWatcherHandlersOn(registrar)
  clearFilesystemChannels(registrar, FILE_WATCH_CHANNELS)
  registerLazyBackendIpcGroup(registrar, FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } =
      await import('../ipc/filesystem/watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
    if (disposed) {
      throw new Error('Backend filesystem IPC handlers disposed while loading file watch')
    }
  })

  const context = createFilesystemHandlerContext(
    store,
    runtime?.getCommitMessageAgentEnvironmentResolvers?.(),
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )
  registerFilesystemReadAndSearchHandlersOn(
    context,
    registrar,
    (channels, load) =>
      registerLazyBackendIpcGroup(registrar, channels, async (ipc) => {
        await load(ipc)
        if (disposed) {
          throw new Error(
            'Backend filesystem IPC handlers disposed while loading read/search handlers'
          )
        }
      }),
    { onLocalLogTailLoaded: () => (localLogTailLoaded = true) }
  )
  registerFilesystemGitHandlersOn(context, registrar, (channels, load) =>
    registerLazyBackendIpcGroup(registrar, channels, async (ipc) => {
      await load(ipc)
      if (disposed) {
        throw new Error('Backend filesystem IPC handlers disposed while loading git handlers')
      }
    })
  )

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
      const stopLocalLogTails = localLogTailLoaded
        ? import('../ipc/filesystem/reads/local-log-tail').then(
            ({ closeAllLocalLogTailWatchers }) => closeAllLocalLogTailWatchers()
          )
        : Promise.resolve()
      const stopHelper = disposeWatcherProcessAndWait()
      const [helperResult] = await Promise.allSettled([
        stopHelper,
        closeAllWatchers(),
        stopLocalLogTails
      ])
      if (helperResult.status === 'rejected') {
        throw helperResult.reason
      }
    })()
    return shutdown
  }
}
