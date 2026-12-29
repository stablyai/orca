import { ipcMain } from 'electron'
import {
  GITHUB_ACCOUNT_CHANNELS,
  GITHUB_ISSUE_MUTATION_CHANNELS,
  GITHUB_PR_MUTATION_CHANNELS,
  GITHUB_PR_REVIEW_CHANNELS,
  GITHUB_PROJECT_VIEW_CHANNELS
} from '../../../shared/github/github-ipc-channels'
import type { Store } from '../../persistence/loading-store/store'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'

function clearChannels(channels: readonly string[]): void {
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
}

export function registerLazyGitHubSecondaryHandlers(store: Store): void {
  clearChannels(GITHUB_PROJECT_VIEW_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_PROJECT_VIEW_CHANNELS, async (ipc) => {
    const { registerGitHubProjectViewHandlers } = await import('./github-project-view-handlers')
    registerGitHubProjectViewHandlers(ipc)
  })

  clearChannels(GITHUB_PR_REVIEW_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_PR_REVIEW_CHANNELS, async (ipc) => {
    const { registerGitHubPRReviewHandlers } = await import('./github-pr-review-handlers')
    registerGitHubPRReviewHandlers(store, ipc)
  })

  clearChannels(GITHUB_PR_MUTATION_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_PR_MUTATION_CHANNELS, async (ipc) => {
    const { registerGitHubPRMutationHandlers } = await import('./github-pr-mutation-handlers')
    registerGitHubPRMutationHandlers(store, ipc)
  })

  clearChannels(GITHUB_ISSUE_MUTATION_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_ISSUE_MUTATION_CHANNELS, async (ipc) => {
    const { registerGitHubIssueMutationHandlers } = await import('./github-issue-mutation-handlers')
    registerGitHubIssueMutationHandlers(store, ipc)
  })

  clearChannels(GITHUB_ACCOUNT_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerGitHubAccountHandlers } = await import('./github-account-handlers')
    registerGitHubAccountHandlers(store, ipc)
  })
}
