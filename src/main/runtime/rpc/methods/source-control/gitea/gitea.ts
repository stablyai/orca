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
} from '#shared/rpc-contract/source-control/gitea-params'

export const GITEA_METHODS = [
  defineMethod({
    name: 'gitea.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => getStatus()
  }),
  defineMethod({
    name: 'gitea.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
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
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: GiteaServerIdParams,
    handler: async (params) => {
      await disconnect(params.serverId)
      _resetPreflightCache()
    }
  }),
  defineMethod({
    name: 'gitea.testConnection',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: GiteaServerIdParams,
    handler: async (params) => testConnection(params.serverId)
  }),
  defineMethod({
    name: 'gitea.listWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaWorkItemsList,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoWorkItems(params)
  }),
  defineMethod({
    name: 'gitea.issue',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoIssue(params)
  }),
  defineMethod({
    name: 'gitea.issueComments',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoIssueComments(params)
  }),
  defineMethod({
    name: 'gitea.labels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaRepoSelector,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoLabels(params.repo)
  }),
  defineMethod({
    name: 'gitea.assignees',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaRepoSelector,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoAssignees(params.repo)
  }),
  defineMethod({
    name: 'gitea.createIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaCreateIssue,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.createGiteaRepoIssue(params)
  }),
  defineMethod({
    name: 'gitea.updateIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaUpdateIssue,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.updateGiteaRepoIssue(params)
  }),
  defineMethod({
    name: 'gitea.addIssueComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaAddIssueComment,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.addGiteaRepoIssueComment(params)
  }),
  defineMethod({
    name: 'gitea.prDetail',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPullRequestDetail(params)
  }),
  defineMethod({
    name: 'gitea.prFiles',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoPullRequestFiles(params)
  }),
  defineMethod({
    name: 'gitea.prFileContents',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaPullRequestFileContents,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPullRequestFileContents(params)
  }),
  defineMethod({
    name: 'gitea.prChecks',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaPullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoPullRequestChecks(params)
  }),
  defineMethod({
    name: 'gitea.actionRuns',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaPullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoActionRuns(params)
  }),
  defineMethod({
    name: 'gitea.actionJobLog',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaActionJobLog,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.getGiteaRepoActionJobLog(params)
  }),
  defineMethod({
    name: 'gitea.actionRerun',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaActionRerun,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.rerunGiteaRepoAction(params)
  }),
  defineMethod({
    name: 'gitea.prMerge',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaMergePullRequest,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.mergeGiteaRepoPullRequest(params)
  }),
  defineMethod({
    name: 'gitea.prUpdate',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: GiteaUpdatePullRequest,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.updateGiteaRepoPullRequest(params)
  }),
  defineMethod({
    name: 'gitea.prSubmitReview',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaSubmitPullRequestReview,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.submitGiteaRepoPullRequestReview(params)
  }),
  defineMethod({
    name: 'gitea.prReviewComments',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaIssueByNumber,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.listGiteaRepoPullRequestReviewComments(params)
  }),
  defineMethod({
    name: 'gitea.prAddReviewComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: GiteaAddPullRequestReviewComment,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitea.addGiteaRepoPullRequestReviewComment(params)
  }),
  defineMethod({
    name: 'gitea.matchReferenceUrl',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: GiteaReferenceUrlParams,
    // Answers only whether the URL is on a known server; no token or server detail leaves the host.
    handler: async (params) => ({ gitea: await isConnectedGiteaUrl(params.url) })
  })
]
