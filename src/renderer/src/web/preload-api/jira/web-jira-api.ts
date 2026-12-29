import type { PreloadApi } from '../../../../../preload/api-types'
import { translate } from '@/i18n/i18n'
import { readRuntimeJiraPayload } from '../../../runtime/jira/runtime-jira-payload-stream'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import { requireActiveEnvironment } from '../../runtime/client/web-runtime-session'

const JIRA_NETWORK_TIMEOUT_MS = 30_000
const JIRA_SETTINGS_TIMEOUT_MS = 15_000

type JiraMethod<Name = TypedReplyMethod> = Name extends `jira.${infer Method}` ? Method : never
type JiraReply<Method extends JiraMethod> = RpcResultByMethod[`jira.${Method}`]

function jiraCall<Method extends JiraMethod>(
  method: Method,
  params: RpcSendParams<`jira.${Method}`>,
  timeoutMs = JIRA_NETWORK_TIMEOUT_MS
) {
  return callRuntimeResult<JiraReply<Method>>(`jira.${method}`, params, timeoutMs)
}

// Why: issue bodies with inline images exceed the 1 MiB socket frame, so stream them in chunks.
async function readJiraPayload<Method extends 'getIssue' | 'issueComments'>(
  streamMethod: `${Method}Stream`,
  fallbackMethod: Method,
  args: RpcSendParams<`jira.${Method}`>
): Promise<JiraReply<Method>> {
  const target = { kind: 'environment', environmentId: requireActiveEnvironment().id } as const
  try {
    return await readRuntimeJiraPayload<JiraReply<Method>>(target, `jira.${streamMethod}`, args)
  } catch (error) {
    if (!(error instanceof RuntimeRpcCallError) || error.code !== 'method_not_found') {
      throw error
    }
    // Older servers lack payload streaming but return text-only details one-shot.
    return jiraCall(fallbackMethod, args)
  }
}

export function createWebJiraApi(): PreloadApi['jira'] {
  return {
    connect: (args) => jiraCall('connect', args),
    disconnect: async (args) => {
      await jiraCall('disconnect', args, JIRA_SETTINGS_TIMEOUT_MS)
    },
    selectSite: (args) => jiraCall('selectSite', args, JIRA_SETTINGS_TIMEOUT_MS),
    status: () => jiraCall('status', undefined, JIRA_SETTINGS_TIMEOUT_MS),
    readStatus: () => jiraCall('readStatus', undefined, JIRA_SETTINGS_TIMEOUT_MS),
    testConnection: (args) => jiraCall('testConnection', args),
    // Why: requestId keys desktop-only IPC cancellation; the server has no cancel method.
    searchIssues: ({ requestId: _requestId, ...args }) => jiraCall('searchIssues', args),
    cancelSearchIssues: () => Promise.resolve(),
    listIssues: (args) => jiraCall('listIssues', args),
    getIssue: (args) => readJiraPayload('getIssueStream', 'getIssue', args),
    lookupIssueSummary: ({ requestId: _requestId, ...args }) =>
      jiraCall('lookupIssueSummary', args),
    cancelIssueSummary: () => Promise.resolve(),
    createIssue: (args) => jiraCall('createIssue', args),
    generateIssueSummary: async () => ({
      success: false,
      error: translate(
        'components.jiraIssueTitleField.webUnavailable',
        'Jira title generation is unavailable in the web client.'
      )
    }),
    cancelGenerateIssueSummary: () => Promise.resolve(),
    updateIssue: (args) => jiraCall('updateIssue', args),
    addIssueComment: (args) => jiraCall('addIssueComment', args),
    issueComments: (args) => readJiraPayload('issueCommentsStream', 'issueComments', args),
    listProjects: (args) => jiraCall('listProjects', args),
    listFavouriteFilters: (args) => jiraCall('listFavouriteFilters', args),
    listIssueTypes: (args) => jiraCall('listIssueTypes', args),
    listCreateFields: (args) => jiraCall('listCreateFields', args),
    listPriorities: (args) => jiraCall('listPriorities', args),
    listAssignableUsers: (args) => jiraCall('listAssignableUsers', args),
    // Why: servers expose no project-scoped user search; match the remote-environment fallback.
    listAssignableUsersForProject: ({ query, siteId }) =>
      jiraCall('searchUsers', { query, siteId }),
    searchUsers: (args) => jiraCall('searchUsers', args),
    listTransitions: (args) => jiraCall('listTransitions', args),
    getProjectStatusOrder: (args) => jiraCall('getProjectStatusOrder', args)
  }
}
