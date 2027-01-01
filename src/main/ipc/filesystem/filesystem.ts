import { ipcMain, shell } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { createSenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { registerPerforceHandlers } from '../perforce'
import { isHostWindowDocument } from '../runtime-environments/host-window-document'
import {
  createFilesystemHandlerContext,
  type FilesystemHandlerContext
} from './filesystem-handler-context'
import { registerLazyFilesystemSecondaryHandlers } from './lazy-filesystem-secondary-handlers'
import { registerFilesystemWriteHandlersOn } from './mutations/filesystem-write-ipc-registration'
import { registerFilesystemReadAndSearchHandlersOn } from './reads/filesystem-read-ipc-registration'
import { registerFilesystemGitHandlersOn } from './source-control/filesystem-git-ipc-registration'

const FILE_WATCH_CHANNELS = ['fs:watchFile', 'fs:unwatchFile'] as const

function clearChannels(channels: readonly string[]): void {
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
}

export function registerFilesystemHandlers(
  store: Store,
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers,
  beforeEditorSave?: FilesystemHandlerContext['beforeEditorSave']
): void {
  const context: FilesystemHandlerContext = {
    ...createFilesystemHandlerContext(
      store,
      commitMessageAgentEnv,
      createSenderScopedRequestCancellations(),
      createSenderScopedRequestCancellations()
    ),
    beforeEditorSave,
    isHostWindowDocument,
    trashItem: (targetPath) => shell.trashItem(targetPath)
  }

  registerFilesystemReadAndSearchHandlersOn(context, ipcMain, registerLazyIpcHandleGroup)
  registerFilesystemWriteHandlersOn(context, ipcMain, registerLazyIpcHandleGroup)

  registerFilesystemGitHandlersOn(context, ipcMain, registerLazyIpcHandleGroup)
  registerLazyFilesystemSecondaryHandlers(context)
  registerPerforceHandlers(store, commitMessageAgentEnv)

  clearChannels(FILE_WATCH_CHANNELS)
  registerLazyIpcHandleGroup(FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } = await import('./watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
  })
}
