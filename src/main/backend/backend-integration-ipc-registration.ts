import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  type BackendCoreIpcHostSendChannel
} from '#shared/backend/backend-runtime-contract'
import {
  GITHUB_ACCOUNT_CHANNELS,
  GITHUB_ISSUE_MUTATION_CHANNELS,
  GITHUB_PR_MUTATION_CHANNELS,
  GITHUB_PR_READ_CHANNELS,
  GITHUB_PR_REVIEW_CHANNELS,
  GITHUB_PROJECT_VIEW_CHANNELS,
  GITHUB_WORK_ITEM_CHANNELS
} from '#shared/github/github-ipc-channels'
import { MERGE_QUEUE_CHANNELS } from '#shared/source-control/merge-queue/merge-queue-channels'
import { setGitHubWorkItemMutationPort } from '../github/work-items/github-work-item-mutation-port'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { registerGitHubPRRefreshHandlers } from '../ipc/source-control/github-pr-refresh-handlers'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'

const channelsByPrefix = (prefix: string) =>
  BACKEND_CORE_IPC_INVOKE_CHANNELS.filter((c) => c.startsWith(prefix))

type RegisterBackendIntegrationIpcOptions = {
  registrar: IpcHandleRegistrar
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hasLiveDesktopRenderer: () => boolean
  hasLiveSender: (senderId: number) => boolean
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => void
}

/** Registers Row 11a + 11b integration IPC groups (GitHub, hosted review, GitLab, Jira, Linear, Bitbucket) in the desktop backend. */
export function registerBackendIntegrationIpcHandlers(
  opts: RegisterBackendIntegrationIpcOptions
): void {
  const { registrar, runtime, store, services, hasLiveDesktopRenderer, hasLiveSender, hostSend } =
    opts

  setGitHubWorkItemMutationPort((payload, senderId) => {
    if (hasLiveDesktopRenderer()) {
      hostSend(senderId ?? null, 'gh:workItemMutated', [payload])
    }
  })

  registerGitHubPRRefreshHandlers(store, services.stats, runtime.parts.events, registrar, {
    isRendererOpen: hasLiveSender,
    sendToTrustedUI: (channel, payload) => {
      if (channel === 'gh:prRefreshEvent' && hasLiveDesktopRenderer()) {
        hostSend(null, 'gh:prRefreshEvent', [payload])
      }
    }
  })

  registerLazyBackendIpcGroup(registrar, GITHUB_WORK_ITEM_CHANNELS, async (ipc) => {
    const { registerGitHubWorkItemHandlers } =
      await import('../ipc/source-control/github-work-item-handlers')
    registerGitHubWorkItemHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, GITHUB_PR_READ_CHANNELS, async (ipc) => {
    const { registerGitHubPRReadHandlers } =
      await import('../ipc/source-control/github-pr-read-handlers')
    registerGitHubPRReadHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, MERGE_QUEUE_CHANNELS, async (ipc) => {
    const { registerMergeQueueHandlers } =
      await import('../ipc/source-control/merge-queue-handlers')
    registerMergeQueueHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, GITHUB_PROJECT_VIEW_CHANNELS, async (ipc) => {
    const { registerGitHubProjectViewHandlers } =
      await import('../ipc/source-control/github-project-view-handlers')
    registerGitHubProjectViewHandlers(ipc)
  })
  registerLazyBackendIpcGroup(registrar, GITHUB_PR_REVIEW_CHANNELS, async (ipc) => {
    const { registerGitHubPRReviewHandlers } =
      await import('../ipc/source-control/github-pr-review-handlers')
    registerGitHubPRReviewHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, GITHUB_PR_MUTATION_CHANNELS, async (ipc) => {
    const { registerGitHubPRMutationHandlers } =
      await import('../ipc/source-control/github-pr-mutation-handlers')
    registerGitHubPRMutationHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, GITHUB_ISSUE_MUTATION_CHANNELS, async (ipc) => {
    const { registerGitHubIssueMutationHandlers } =
      await import('../ipc/source-control/github-issue-mutation-handlers')
    registerGitHubIssueMutationHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, GITHUB_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerGitHubAccountHandlers } =
      await import('../ipc/source-control/github-account-handlers')
    registerGitHubAccountHandlers(store, ipc)
  })
  // Populated boots poll PR status; its own group keeps it off the heavy lazy-workspace chunk.
  registerLazyBackendIpcGroup(registrar, ['hostedReview:forBranch'], async (ipc) => {
    const { registerHostedReviewForBranchHandler } =
      await import('../ipc/source-control/hosted-review-for-branch')
    registerHostedReviewForBranchHandler(store, services.stats, ipc)
  })
  const hostedReviewChannels = channelsByPrefix('hostedReview:').filter(
    (channel) => channel !== 'hostedReview:forBranch'
  )
  registerLazyBackendIpcGroup(registrar, hostedReviewChannels, async (ipc) => {
    const { registerHostedReviewHandlers } = await import('../ipc/source-control/hosted-review')
    registerHostedReviewHandlers(store, services.stats, ipc)
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('gitlab:'), async (ipc) => {
    const { registerGitLabHandlers } = await import('../ipc/source-control/gitlab')
    registerGitLabHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('jira:'), async (ipc) => {
    const [{ registerJiraHandlers }, { registerJiraIssueSummaryGenerationHandlers }] =
      await Promise.all([
        import('../ipc/jira/register-handlers'),
        import('../ipc/jira/issue-summary-generation')
      ])
    registerJiraHandlers(ipc)
    registerJiraIssueSummaryGenerationHandlers(
      store,
      runtime.parts.host.accounts.getCommitMessageAgentEnvironment(),
      ipc
    )
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('linear:'), async (ipc) => {
    const { registerLinearHandlers } = await import('../ipc/linear/register-handlers')
    registerLinearHandlers(ipc)
  })
  registerLazyBackendIpcGroup(registrar, channelsByPrefix('bitbucket:'), async (ipc) => {
    const { registerBitbucketHandlers } = await import('../ipc/source-control/bitbucket')
    registerBitbucketHandlers(ipc)
  })
}
