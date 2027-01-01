import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  GenerateIssueSummary,
  CancelGenerateIssueSummary
} from '#shared/rpc-contract/jira/jira-params'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import { addFanoutListener } from '../../runtime/events/event-listener-fanout'

const loadJiraIssueSummaryRequests = () =>
  import('../../text-generation/requests/jira-issue-summary-requests')

export function registerJiraIssueSummaryGenerationHandlers(
  store: Pick<Store, 'getSettings'>,
  commitMessageAgentEnv: CommitMessageAgentEnvironmentResolvers | undefined,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('jira:generateIssueSummary', async (event, args: unknown) => {
    const request = GenerateIssueSummary.parse(args)
    const owner = `window:${event.sender.id}`
    const { cancelJiraIssueSummaryRequest, generateJiraIssueSummaryRequest } =
      await loadJiraIssueSummaryRequests()
    if (event.sender.isDestroyed()) {
      throw new Error('The window closed before the summary started')
    }
    const cancel = (): void => cancelJiraIssueSummaryRequest(owner, request)
    const releaseDestroyed = addFanoutListener(event.sender, 'destroyed', cancel)
    try {
      return await generateJiraIssueSummaryRequest(
        {
          getSettings: () => store.getSettings(),
          getAgentEnvironment: () => commitMessageAgentEnv
        },
        owner,
        request
      )
    } finally {
      releaseDestroyed()
    }
  })
  ipc.handle('jira:cancelGenerateIssueSummary', async (event, args: unknown) => {
    const { cancelJiraIssueSummaryRequest } = await loadJiraIssueSummaryRequests()
    cancelJiraIssueSummaryRequest(
      `window:${event.sender.id}`,
      CancelGenerateIssueSummary.parse(args)
    )
  })
}
