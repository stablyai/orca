import {
  FILESYSTEM_DOWNLOAD_CHANNELS,
  FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS,
  FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS,
  FILESYSTEM_GIT_PR_GENERATION_CHANNELS,
  FILESYSTEM_GIT_URL_CHANNELS
} from '../../../shared/backend/backend-filesystem-ipc-channels'
import {
  clearFilesystemChannels,
  type FilesystemGroupRegistrationOptions
} from '../../backend/backend-filesystem-ipc-registration'
import type { FilesystemHandlerContext } from './filesystem-handler-context'

export function registerLazyFilesystemSecondaryHandlers(
  context: FilesystemHandlerContext,
  options: FilesystemGroupRegistrationOptions
): void {
  const { registrar, registerLazy } = options

  clearFilesystemChannels(registrar, FILESYSTEM_DOWNLOAD_CHANNELS)
  registerLazy(FILESYSTEM_DOWNLOAD_CHANNELS, async (ipc) => {
    const { registerFilesystemDownloadHandlers } =
      await import('./downloads/filesystem-download-handlers')
    registerFilesystemDownloadHandlers(context, ipc)
  })

  clearFilesystemChannels(registrar, FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS)
  registerLazy(FILESYSTEM_GIT_COMMIT_GENERATION_CHANNELS, async (ipc) => {
    const { registerFilesystemGitCommitGenerationHandlers } =
      await import('./source-control/filesystem-git-commit-generation-handlers')
    registerFilesystemGitCommitGenerationHandlers(context, ipc)
  })

  clearFilesystemChannels(registrar, FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS)
  registerLazy(FILESYSTEM_GIT_MODEL_DISCOVERY_CHANNELS, async (ipc) => {
    const { registerFilesystemGitModelDiscoveryHandlers } =
      await import('./source-control/filesystem-git-model-discovery-handlers')
    registerFilesystemGitModelDiscoveryHandlers(context, ipc)
  })

  clearFilesystemChannels(registrar, FILESYSTEM_GIT_PR_GENERATION_CHANNELS)
  registerLazy(FILESYSTEM_GIT_PR_GENERATION_CHANNELS, async (ipc) => {
    const { registerFilesystemGitPullRequestGenerationHandlers } =
      await import('./source-control/filesystem-git-pull-request-generation-handlers')
    registerFilesystemGitPullRequestGenerationHandlers(context, ipc)
  })

  clearFilesystemChannels(registrar, FILESYSTEM_GIT_URL_CHANNELS)
  registerLazy(FILESYSTEM_GIT_URL_CHANNELS, async (ipc) => {
    const { registerFilesystemGitUrlHandlers } =
      await import('./source-control/filesystem-git-url-handlers')
    registerFilesystemGitUrlHandlers(context, ipc)
  })
}
