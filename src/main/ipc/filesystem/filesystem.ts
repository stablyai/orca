import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { createSenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import {
  createFilesystemHandlerContext,
  type FilesystemHandlerContext
} from './filesystem-handler-context'
import { registerLazyFilesystemSecondaryHandlers } from './lazy-filesystem-secondary-handlers'
import { registerFilesystemReadAndSearchHandlersOn } from './reads/filesystem-read-ipc-registration'
import { registerFilesystemGitHandlersOn } from './source-control/filesystem-git-ipc-registration'

const FILESYSTEM_WRITE_CHANNELS = [
  'fs:writeFile',
  'fs:writeFileBytes',
  'fs:deletePath',
  'fs:createFile',
  'fs:createDir',
  'fs:rename',
  'fs:copy',
  'fs:importExternalPaths',
  'fs:stageExternalPathsForRuntimeUpload',
  'fs:uploadExternalFileToRuntime',
  'fs:resolveDroppedPathsForAgent',
  'fs:uploadPathsToAgentSessionAttachments',
  'fs:abortAgentSessionAttachmentUpload'
] as const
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
    beforeEditorSave
  }

  registerFilesystemReadAndSearchHandlersOn(context, ipcMain, registerLazyIpcHandleGroup)

  clearChannels(FILESYSTEM_WRITE_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_WRITE_CHANNELS, async (ipc) => {
    const { registerFilesystemWriteHandlers } =
      await import('./mutations/filesystem-write-handlers')
    registerFilesystemWriteHandlers(context, ipc)
  })

  registerFilesystemGitHandlersOn(context, ipcMain, registerLazyIpcHandleGroup)
  registerLazyFilesystemSecondaryHandlers(context)

  clearChannels(FILE_WATCH_CHANNELS)
  registerLazyIpcHandleGroup(FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } = await import('./watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
  })
}
