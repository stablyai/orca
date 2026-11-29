import { defineMethod } from '../../../core'
import { _resetPreflightCache } from '../../../../../preflight/agent-detection'
import { isConnectedGiteaUrl } from '../../../../../gitea/references/gitea-reference-host'
import {
  connect,
  disconnect,
  getStatus,
  testConnection
} from '../../../../../gitea/servers/gitea-server-connection'
import {
  GiteaActionJobLog,
  GiteaActionRerun,
  GiteaAddIssueComment,
  GiteaAddPullRequestReviewComment,
  GiteaConnectParams,
  GiteaCreateIssue,
  GiteaIssueByNumber,
  GiteaMergePullRequest,
  GiteaPullRequestChecks,
  GiteaPullRequestFileContents,
  GiteaReferenceUrlParams,
  GiteaRepoSelector,
  GiteaServerIdParams,
  GiteaSubmitPullRequestReview,
  GiteaUpdateIssue,
  GiteaUpdatePullRequest,
  GiteaWorkItemsList
} from '../../../../../../shared/rpc-contract/source-control/gitea-params'

export const GITEA_METHODS = [
  defineMethod({
    name: 'gitea.status',
    permission: 'workspace',
    params: null,
    handler: async () => getStatus()
  }),
  defineMethod({
    name: 'gitea.connect',
    permission: 'accounts-admin',
    params: GiteaConnectParams,
    handler: async (params) => {
      const result = await connect(params)
      if (result.ok) {
        _resetPreflightCache()
      }
      return result
    }
  }),
  defineMethod({
    name: 'gitea.disconnect',
    permission: 'accounts-admin',
    params: GiteaServerIdParams,
    handler: async (params) => {
      await disconnect(params.serverId)
      _resetPreflightCache()
    }
  }),
  defineMethod({
    name: 'gitea.testConnection',
    permission: 'workspace',
    params: GiteaServerIdParams,
    handler: async (params) => testConnection(params.serverId)
  }),
  defineMethod({
    name: 'gitea.listWorkItems',
    permission: 'workspace',
    params: GiteaWorkItemsList,
    handler: async (params, { runtime }) => runtime.listGiteaRepoWorkItems(params)
  }),
  defineMethod({
    name: 'gitea.issue',
    permission: 'workspace',
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) => runtime.getGiteaRepoIssue(params)
  }),
  defineMethod({
    name: 'gitea.issueComments',
    permission: 'workspace',
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) => runtime.listGiteaRepoIssueComments(params)
  }),
  defineMethod({
    name: 'gitea.labels',
    permission: 'workspace',
    params: GiteaRepoSelector,
    handler: async (params, { runtime }) => runtime.listGiteaRepoLabels(params.repo)
  }),
  defineMethod({
    name: 'gitea.assignees',
    permission: 'workspace',
    params: GiteaRepoSelector,
    handler: async (params, { runtime }) => runtime.listGiteaRepoAssignees(params.repo)
  }),
  defineMethod({
    name: 'gitea.createIssue',
    permission: 'workspace',
    params: GiteaCreateIssue,
    handler: async (params, { runtime }) => runtime.createGiteaRepoIssue(params)
  }),
  defineMethod({
    name: 'gitea.updateIssue',
    permission: 'workspace',
    params: GiteaUpdateIssue,
    handler: async (params, { runtime }) => runtime.updateGiteaRepoIssue(params)
  }),
  defineMethod({
    name: 'gitea.addIssueComment',
    permission: 'workspace',
    params: GiteaAddIssueComment,
    handler: async (params, { runtime }) => runtime.addGiteaRepoIssueComment(params)
  }),
  defineMethod({
    name: 'gitea.prDetail',
    permission: 'workspace',
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) => runtime.getGiteaRepoPullRequestDetail(params)
  }),
  defineMethod({
    name: 'gitea.prFiles',
    permission: 'workspace',
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) => runtime.listGiteaRepoPullRequestFiles(params)
  }),
  defineMethod({
    name: 'gitea.prFileContents',
    permission: 'workspace',
    params: GiteaPullRequestFileContents,
    handler: async (params, { runtime }) => runtime.getGiteaRepoPullRequestFileContents(params)
  }),
  defineMethod({
    name: 'gitea.prChecks',
    permission: 'workspace',
    params: GiteaPullRequestChecks,
    handler: async (params, { runtime }) => runtime.getGiteaRepoPullRequestChecks(params)
  }),
  defineMethod({
    name: 'gitea.actionRuns',
    permission: 'workspace',
    params: GiteaPullRequestChecks,
    handler: async (params, { runtime }) => runtime.listGiteaRepoActionRuns(params)
  }),
  defineMethod({
    name: 'gitea.actionJobLog',
    permission: 'workspace',
    params: GiteaActionJobLog,
    handler: async (params, { runtime }) => runtime.getGiteaRepoActionJobLog(params)
  }),
  defineMethod({
    name: 'gitea.actionRerun',
    permission: 'workspace',
    params: GiteaActionRerun,
    handler: async (params, { runtime }) => runtime.rerunGiteaRepoAction(params)
  }),
  defineMethod({
    name: 'gitea.prMerge',
    permission: 'workspace',
    params: GiteaMergePullRequest,
    handler: async (params, { runtime }) => runtime.mergeGiteaRepoPullRequest(params)
  }),
  defineMethod({
    name: 'gitea.prUpdate',
    permission: 'workspace',
    params: GiteaUpdatePullRequest,
    handler: async (params, { runtime }) => runtime.updateGiteaRepoPullRequest(params)
  }),
  defineMethod({
    name: 'gitea.prSubmitReview',
    permission: 'workspace',
    params: GiteaSubmitPullRequestReview,
    handler: async (params, { runtime }) => runtime.submitGiteaRepoPullRequestReview(params)
  }),
  defineMethod({
    name: 'gitea.prReviewComments',
    permission: 'workspace',
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) => runtime.listGiteaRepoPullRequestReviewComments(params)
  }),
  defineMethod({
    name: 'gitea.prAddReviewComment',
    permission: 'workspace',
    params: GiteaAddPullRequestReviewComment,
    handler: async (params, { runtime }) => runtime.addGiteaRepoPullRequestReviewComment(params)
  }),
  defineMethod({
    name: 'gitea.matchReferenceUrl',
    permission: 'workspace',
    params: GiteaReferenceUrlParams,
    // Answers only whether the URL is on a known server; no token or server detail leaves the host.
    handler: async (params) => ({ gitea: await isConnectedGiteaUrl(params.url) })
  })
]
