import { ipcMain } from 'electron'
import { setGitHubWorkItemMutationPort } from '../../github/work-items/github-work-item-mutation-port'
import {
  GITHUB_PR_READ_CHANNELS,
  GITHUB_WORK_ITEM_CHANNELS
} from '#shared/github/github-ipc-channels'
import { MERGE_QUEUE_CHANNELS } from '#shared/source-control/merge-queue/merge-queue-channels'
import { electronPRRefreshRenderer } from '../../host/electron-pr-refresh-renderer'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeEventsPart } from '../../runtime/events/runtime-events-part'
import type { StatsCollector } from '../../stats/collector'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { registerGitHubPRRefreshHandlers } from './github-pr-refresh-handlers'
import { broadcastGitHubWorkItemMutation } from './github-work-item-mutation-events'
import { registerLazyGitHubSecondaryHandlers } from './lazy-github-secondary-handlers'

function clearChannels(channels: readonly string[]): void {
  for (const channel of channels) {
    ipcMain.removeHandler(channel)
  }
}

export function registerGitHubHandlers(
  store: Store,
  stats: StatsCollector,
  events: Pick<RuntimeEventsPart, 'notifyPullRequestChangedForRemoteClients'>
): void {
  setGitHubWorkItemMutationPort(broadcastGitHubWorkItemMutation)
  registerGitHubPRRefreshHandlers(store, stats, events, ipcMain, electronPRRefreshRenderer)

  clearChannels(GITHUB_WORK_ITEM_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_WORK_ITEM_CHANNELS, async (ipc) => {
    const { registerGitHubWorkItemHandlers } = await import('./github-work-item-handlers')
    registerGitHubWorkItemHandlers(store, ipc)
  })

  clearChannels(GITHUB_PR_READ_CHANNELS)
  registerLazyIpcHandleGroup(GITHUB_PR_READ_CHANNELS, async (ipc) => {
    const { registerGitHubPRReadHandlers } = await import('./github-pr-read-handlers')
    registerGitHubPRReadHandlers(store, ipc)
  })

  clearChannels(MERGE_QUEUE_CHANNELS)
  registerLazyIpcHandleGroup(MERGE_QUEUE_CHANNELS, async (ipc) => {
    const { registerMergeQueueHandlers } = await import('./merge-queue-handlers')
    registerMergeQueueHandlers(store, ipc)
  })

  registerLazyGitHubSecondaryHandlers(store)
}
