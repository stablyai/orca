import { NOTEBOOK_IPC_CHANNELS } from '../../shared/backend/backend-notebook-ipc-channels'
import {
  clearFilesystemChannels,
  type FilesystemIpcRegistrar
} from '../ipc/filesystem/watchers/filesystem-watcher-ipc-registration'
import { registerNotebookHandlersOn } from '../ipc/notebook-ipc-registration'
import type { Store } from '../persistence/loading-store/store'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

/** Registers backend-owned notebook IPC handlers lazily and shuts down every kernel on dispose. */
export function registerBackendNotebookIpcHandlers(options: {
  registrar: FilesystemIpcRegistrar
  store: Store
}): () => Promise<void> {
  const { registrar, store } = options
  let disposed = false
  let loaded = false
  let shutdown: Promise<void> | undefined

  registerNotebookHandlersOn(
    store,
    registrar,
    (channels, load) =>
      registerLazyBackendIpcGroup(registrar, channels, async (ipc) => {
        await load(ipc)
        if (disposed) {
          throw new Error('Backend notebook IPC handlers disposed while loading')
        }
      }),
    { onLoaded: () => (loaded = true), isDisposed: () => disposed }
  )

  return () => {
    if (shutdown) {
      return shutdown
    }
    disposed = true
    clearFilesystemChannels(registrar, NOTEBOOK_IPC_CHANNELS)
    shutdown = loaded
      ? import('../notebook/running-notebook-kernels').then(
          ({ shutdownAllRunningNotebookKernels }) => shutdownAllRunningNotebookKernels()
        )
      : Promise.resolve()
    return shutdown
  }
}
