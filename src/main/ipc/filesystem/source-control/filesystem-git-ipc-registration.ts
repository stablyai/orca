import {
  FILESYSTEM_GIT_ABORT_CHANNELS,
  FILESYSTEM_GIT_AT_RISK_CHANNELS,
  FILESYSTEM_GIT_COMMIT_CHANNELS,
  FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS,
  FILESYSTEM_GIT_DIFF_CHANNELS,
  FILESYSTEM_GIT_HISTORY_CHANNELS,
  FILESYSTEM_GIT_INDEX_CHANNELS,
  FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS,
  FILESYSTEM_GIT_PR_GENERATION_CHANNELS,
  FILESYSTEM_GIT_REBASE_CHANNELS,
  FILESYSTEM_GIT_REMOTE_CHANNELS,
  FILESYSTEM_GIT_STATUS_CHANNELS,
  FILESYSTEM_GIT_URL_CHANNELS,
  FILESYSTEM_JJ_CHANNELS
} from '#shared/backend/backend-filesystem-ipc-channels'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import {
  clearFilesystemChannels,
  type FilesystemIpcRegistrar
} from '../watchers/filesystem-watcher-ipc-registration'

export type LazyFilesystemIpcGroupRegistrar = (
  channels: readonly string[],
  load: (ipc: IpcHandleRegistrar) => Promise<void>
) => void

/** Clears and lazily registers all 13 Git IPC channel groups and the jj group on Electron `ipcMain` or the backend registrar. */
export function registerFilesystemGitHandlersOn(
  context: FilesystemHandlerContext,
  registrar: FilesystemIpcRegistrar,
  registerLazy: LazyFilesystemIpcGroupRegistrar
): void {
  const registerGroup = (
    channels: readonly string[],
    load: (ipc: IpcHandleRegistrar) => Promise<void>
  ): void => {
    clearFilesystemChannels(registrar, channels)
    registerLazy(channels, load)
  }

  registerGroup(FILESYSTEM_GIT_STATUS_CHANNELS, async (ipc) => {
    const { registerFilesystemGitStatusHandlers } = await import('./filesystem-git-status-handlers')
    registerFilesystemGitStatusHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_HISTORY_CHANNELS, async (ipc) => {
    const { registerFilesystemGitHistoryHandlers } =
      await import('./filesystem-git-history-handlers')
    registerFilesystemGitHistoryHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_AT_RISK_CHANNELS, async (ipc) => {
    const { registerFilesystemGitAtRiskLocalFilesHandlers } =
      await import('./filesystem-git-at-risk-local-files-handlers')
    registerFilesystemGitAtRiskLocalFilesHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_REBASE_CHANNELS, async (ipc) => {
    const { registerFilesystemGitRebaseHandlers } = await import('./filesystem-git-rebase-handlers')
    registerFilesystemGitRebaseHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_ABORT_CHANNELS, async (ipc) => {
    const { registerFilesystemGitAbortHandlers } = await import('./filesystem-git-abort-handlers')
    registerFilesystemGitAbortHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_COMMIT_CHANNELS, async (ipc) => {
    const { registerFilesystemGitCommitHandlers } = await import('./filesystem-git-commit-handlers')
    registerFilesystemGitCommitHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_REMOTE_CHANNELS, async (ipc) => {
    const { registerFilesystemGitRemoteHandlers } =
      await import('../git-remote/filesystem-git-remote-handlers')
    registerFilesystemGitRemoteHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_DIFF_CHANNELS, async (ipc) => {
    const { registerFilesystemGitDiffHandlers } = await import('./filesystem-git-diff-handlers')
    registerFilesystemGitDiffHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_JJ_CHANNELS, async (ipc) => {
    const { registerFilesystemJjHandlers } = await import('./filesystem-jj-handlers')
    registerFilesystemJjHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_INDEX_CHANNELS, async (ipc) => {
    const { registerFilesystemGitIndexHandlers } = await import('./filesystem-git-index-handlers')
    registerFilesystemGitIndexHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS, async (ipc) => {
    const { registerFilesystemGitCommitGenerationHandlers } =
      await import('./filesystem-git-commit-generation-handlers')
    registerFilesystemGitCommitGenerationHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS, async (ipc) => {
    const { registerFilesystemGitModelDiscoveryHandlers } =
      await import('./filesystem-git-model-discovery-handlers')
    registerFilesystemGitModelDiscoveryHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_PR_GENERATION_CHANNELS, async (ipc) => {
    const { registerFilesystemGitPullRequestGenerationHandlers } =
      await import('./filesystem-git-pull-request-generation-handlers')
    registerFilesystemGitPullRequestGenerationHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_GIT_URL_CHANNELS, async (ipc) => {
    const { registerFilesystemGitUrlHandlers } = await import('./filesystem-git-url-handlers')
    registerFilesystemGitUrlHandlers(context, ipc)
  })
}
