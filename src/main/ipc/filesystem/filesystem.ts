import { ipcMain } from 'electron'
import {
  FILESYSTEM_CONTENT_SEARCH_CHANNELS,
  FILESYSTEM_GIT_ABORT_CHANNELS,
  FILESYSTEM_GIT_AT_RISK_CHANNELS,
  FILESYSTEM_GIT_COMMIT_CHANNELS,
  FILESYSTEM_GIT_DIFF_CHANNELS,
  FILESYSTEM_GIT_HISTORY_CHANNELS,
  FILESYSTEM_GIT_INDEX_CHANNELS,
  FILESYSTEM_GIT_REBASE_CHANNELS,
  FILESYSTEM_GIT_REMOTE_CHANNELS,
  FILESYSTEM_GIT_STATUS_CHANNELS,
  FILESYSTEM_READ_CHANNELS,
  FILESYSTEM_SEARCH_CHANNELS,
  FILESYSTEM_WRITE_CHANNELS,
  LOCAL_LOG_TAIL_CHANNELS
} from '../../../shared/backend/backend-filesystem-ipc-channels'
import {
  clearFilesystemChannels,
  registerFileWatchGroup,
  type FilesystemGroupRegistrationOptions
} from '../../backend/backend-filesystem-ipc-registration'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { createSenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import {
  createFilesystemHandlerContext,
  type FilesystemHandlerContext
} from './filesystem-handler-context'
import { registerLazyFilesystemSecondaryHandlers } from './lazy-filesystem-secondary-handlers'

export function registerFilesystemHandlers(
  store: Store,
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers,
  beforeEditorSave?: FilesystemHandlerContext['beforeEditorSave']
): void {
  const options: FilesystemGroupRegistrationOptions = {
    registrar: ipcMain,
    registerLazy: registerLazyIpcHandleGroup
  }
  const clearChannels = (channels: readonly string[]): void =>
    clearFilesystemChannels(options.registrar, channels)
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
  options.registerLazy(FILESYSTEM_READ_CHANNELS, async (ipc) => {
    const { registerFilesystemReadHandlers } = await import('./reads/filesystem-read-handlers')
    registerFilesystemReadHandlers(context, ipc)
  })
  clearChannels(FILESYSTEM_GIT_STATUS_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_STATUS_CHANNELS, async (ipc) => {
    const { registerFilesystemGitStatusHandlers } =
      await import('./source-control/filesystem-git-status-handlers')
    registerFilesystemGitStatusHandlers(context, ipc)
  })
  clearChannels(FILESYSTEM_GIT_HISTORY_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_HISTORY_CHANNELS, async (ipc) => {
    const { registerFilesystemGitHistoryHandlers } =
      await import('./source-control/filesystem-git-history-handlers')
    registerFilesystemGitHistoryHandlers(context, ipc)
  })
  clearChannels(FILESYSTEM_GIT_AT_RISK_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_AT_RISK_CHANNELS, async (ipc) => {
    const { registerFilesystemGitAtRiskLocalFilesHandlers } =
      await import('./source-control/filesystem-git-at-risk-local-files-handlers')
    registerFilesystemGitAtRiskLocalFilesHandlers(context, ipc)
  })
  clearChannels(FILESYSTEM_GIT_REBASE_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_REBASE_CHANNELS, async (ipc) => {
    const { registerFilesystemGitRebaseHandlers } =
      await import('./source-control/filesystem-git-rebase-handlers')
    registerFilesystemGitRebaseHandlers(context, ipc)
  })
  clearChannels(FILESYSTEM_GIT_ABORT_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_ABORT_CHANNELS, async (ipc) => {
    const { registerFilesystemGitAbortHandlers } =
      await import('./source-control/filesystem-git-abort-handlers')
    registerFilesystemGitAbortHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_WRITE_CHANNELS)
  options.registerLazy(FILESYSTEM_WRITE_CHANNELS, async (ipc) => {
    const { registerFilesystemWriteHandlers } =
      await import('./mutations/filesystem-write-handlers')
    registerFilesystemWriteHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_SEARCH_CHANNELS)
  options.registerLazy(FILESYSTEM_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemSearchHandlers } = await import('./search/filesystem-search-handlers')
    registerFilesystemSearchHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_CONTENT_SEARCH_CHANNELS)
  options.registerLazy(FILESYSTEM_CONTENT_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemContentSearchHandler } =
      await import('./search/filesystem-content-search-handler')
    registerFilesystemContentSearchHandler(context, ipc)
  })

  clearChannels(FILESYSTEM_GIT_COMMIT_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_COMMIT_CHANNELS, async (ipc) => {
    const { registerFilesystemGitCommitHandlers } =
      await import('./source-control/filesystem-git-commit-handlers')
    registerFilesystemGitCommitHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_GIT_REMOTE_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_REMOTE_CHANNELS, async (ipc) => {
    const { registerFilesystemGitRemoteHandlers } =
      await import('./git-remote/filesystem-git-remote-handlers')
    registerFilesystemGitRemoteHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_GIT_DIFF_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_DIFF_CHANNELS, async (ipc) => {
    const { registerFilesystemGitDiffHandlers } =
      await import('./source-control/filesystem-git-diff-handlers')
    registerFilesystemGitDiffHandlers(context, ipc)
  })

  clearChannels(FILESYSTEM_GIT_INDEX_CHANNELS)
  options.registerLazy(FILESYSTEM_GIT_INDEX_CHANNELS, async (ipc) => {
    const { registerFilesystemGitIndexHandlers } =
      await import('./source-control/filesystem-git-index-handlers')
    registerFilesystemGitIndexHandlers(context, ipc)
  })

  registerLazyFilesystemSecondaryHandlers(context, options)
  registerFileWatchGroup(store, options)

  clearChannels(LOCAL_LOG_TAIL_CHANNELS)
  options.registerLazy(LOCAL_LOG_TAIL_CHANNELS, async (ipc) => {
    const { registerLocalLogTailHandlers } = await import('./reads/local-log-tail')
    registerLocalLogTailHandlers(store, ipc)
  })
}
