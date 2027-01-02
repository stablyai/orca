import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  FILE_WATCH_CHANNELS,
  FILESYSTEM_DROP_CHANNELS,
  FILESYSTEM_WATCHER_CHANNELS
} from '#shared/backend/backend-filesystem-ipc-channels'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemWriteHandlersOn } from '../ipc/filesystem/mutations/filesystem-write-ipc-registration'
import { registerFilesystemReadAndSearchHandlersOn } from '../ipc/filesystem/reads/filesystem-read-ipc-registration'
import { registerFilesystemGitHandlersOn } from '../ipc/filesystem/source-control/filesystem-git-ipc-registration'
import { disposeWatcherProcessAndWait } from '../filesystem/watcher-process/parcel-watcher-process'
import { desktopWorktreeWatcherRemoval } from '../ipc/filesystem/watchers/filesystem-watcher'
import {
  clearFilesystemChannels,
  registerFilesystemWatcherHandlersOn,
  type FilesystemIpcRegistrar
} from '../ipc/filesystem/watchers/filesystem-watcher-ipc-registration'
import type { IpcHandleListener } from '../ipc/lazy-ipc-group'
import { closeAllWatchers } from '../ipc/filesystem/watchers/filesystem-watcher-shutdown'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import type { Store } from '../persistence/loading-store/store'
import type { RuntimeAccountController } from '../runtime/agent-session/environment/runtime-account-controller'
import type { ChatHostRuntime } from '../runtime/session-tabs/chat/structured-chat-host-contract'
import type { RuntimeWorkspacesPart } from '../runtime/workspaces/runtime-workspaces-part'
import { setWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import { registerLazyBackendIpcGroup, resolveBackendSenderWindow } from './backend-core-ipc-host'

export type RegisterBackendFilesystemIpcOptions = {
  registrar: FilesystemIpcRegistrar
  store: Store
  runtime?: ChatHostRuntime & {
    parts: {
      host: { accounts: Pick<RuntimeAccountController, 'getCommitMessageAgentEnvironment'> }
      workspaces: Pick<RuntimeWorkspacesPart, 'beforeEditorSave'>
    }
  }
  callHost?: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}

/** Registers backend-owned root/file watches, read/search/log-tail, write/upload/drop, and Git handlers plus shutdown cleanup. */
export function registerBackendFilesystemIpcHandlers(
  options: RegisterBackendFilesystemIpcOptions
): () => Promise<void> {
  const { registrar, store, runtime, callHost } = options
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

  const context = {
    ...createFilesystemHandlerContext(
      store,
      runtime?.parts.host.accounts.getCommitMessageAgentEnvironment(),
      createSenderScopedRequestCancellations(),
      createSenderScopedRequestCancellations()
    ),
    isHostWindowDocument: (event: Parameters<IpcHandleListener>[0]) =>
      resolveBackendSenderWindow(event.sender) !== null,
    ...(runtime
      ? {
          beforeEditorSave: (path: string) => runtime.parts.workspaces.beforeEditorSave(path)
        }
      : {}),
    ...(callHost
      ? {
          trashItem: async (targetPath: string) => {
            await callHost({ op: 'trash', path: targetPath })
          }
        }
      : {})
  }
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
  registerFilesystemWriteHandlersOn(context, registrar, (channels, load) =>
    registerLazyBackendIpcGroup(registrar, channels, async (ipc) => {
      await load(ipc)
      if (disposed) {
        throw new Error('Backend filesystem IPC handlers disposed while loading write handlers')
      }
    })
  )
  clearFilesystemChannels(registrar, FILESYSTEM_DROP_CHANNELS)
  registerLazyBackendIpcGroup(registrar, FILESYSTEM_DROP_CHANNELS, async (ipc) => {
    const { registerDroppedPathPreparationOn } =
      await import('../window/file-drop/dropped-path-preparation-registration')
    registerDroppedPathPreparationOn({
      ipc,
      getActive: () => ({
        store,
        load: async () => {
          if (!runtime) {
            return null
          }
          const [
            { ensureStructuredAgentSessionHostUnlessRefused },
            { getAgentSessionAttachmentStore }
          ] = await Promise.all([
            import('../runtime/agent-session/installation/structured-agent-session-host-refusal'),
            import('../native-chat/agent-session-attachments/agent-session-attachment-store-registry')
          ])
          await ensureStructuredAgentSessionHostUnlessRefused(() =>
            runtime.parts.chatHost.ensureStructuredAgentSessionHost()
          )
          return getAgentSessionAttachmentStore()
        }
      }),
      isFullTrustSender: (sender) => resolveBackendSenderWindow(sender) !== null
    })
    if (disposed) {
      throw new Error('Backend filesystem IPC handlers disposed while loading drop handlers')
    }
  })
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
