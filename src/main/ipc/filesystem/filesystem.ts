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
import { registerFilesystemGitHandlersOn } from './source-control/filesystem-git-ipc-registration'

const FILESYSTEM_READ_CHANNELS = [
  'fs:readFileChunk',
  'fs:readDir',
  'fs:readFile',
  'fs:readPreviewRange',
  'fs:grantRuntimeFilePreview',
  'fs:listMarkdownDocuments',
  'fs:stat',
  'fs:findSymlinkBelowRoot',
  'fs:resolveSymlinkedFiles',
  'fs:pathsExist',
  'fs:pathExists',
  'fs:saveConvertedImage',
  'fs:discardConvertedImages'
] as const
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
const FILESYSTEM_SEARCH_CHANNELS = ['fs:listFiles', 'fs:cancelListFiles'] as const
const FILESYSTEM_CONTENT_SEARCH_CHANNELS = ['fs:search', 'fs:cancelSearch'] as const
const FILE_WATCH_CHANNELS = ['fs:watchFile', 'fs:unwatchFile'] as const

const LOCAL_LOG_TAIL_CHANNELS = [
  'fs:readLocalLogTail',
  'fs:startLocalLogTail',
  'fs:stopLocalLogTail'
] as const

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

  clearChannels(FILESYSTEM_READ_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_READ_CHANNELS, async (ipc) => {
    const { registerFilesystemReadHandlers } = await import('./reads/filesystem-read-handlers')
    registerFilesystemReadHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_WRITE_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_WRITE_CHANNELS, async (ipc) => {
    const { registerFilesystemWriteHandlers } =
      await import('./mutations/filesystem-write-handlers')
    registerFilesystemWriteHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_SEARCH_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemSearchHandlers } = await import('./search/filesystem-search-handlers')
    registerFilesystemSearchHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_CONTENT_SEARCH_CHANNELS)
  registerLazyIpcHandleGroup(FILESYSTEM_CONTENT_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemContentSearchHandler } =
      await import('./search/filesystem-content-search-handler')
    registerFilesystemContentSearchHandler(context, ipc)
  })

  registerFilesystemGitHandlersOn(context, ipcMain, registerLazyIpcHandleGroup)
  registerLazyFilesystemSecondaryHandlers(context)

  clearChannels(FILE_WATCH_CHANNELS)
  registerLazyIpcHandleGroup(FILE_WATCH_CHANNELS, async (ipc) => {
    const { registerFileWatchHandlers } = await import('./watchers/filesystem-file-watch')
    registerFileWatchHandlers(store, ipc)
  })

  clearChannels(LOCAL_LOG_TAIL_CHANNELS)
  registerLazyIpcHandleGroup(LOCAL_LOG_TAIL_CHANNELS, async (ipc) => {
    const { registerLocalLogTailHandlers } = await import('./reads/local-log-tail')
    registerLocalLogTailHandlers(store, ipc)
  })
}
