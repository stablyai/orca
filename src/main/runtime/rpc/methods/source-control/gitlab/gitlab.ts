import { defineMethod } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { normalizeGitLabIssueListArgs } from '../../../../../gitlab/requests/gitlab-preload-args'
import { toGitLabJobLogExcerptResult } from '../../../../../../shared/source-control/checks/gitlab/gitlab-job-log-excerpt'
import {
  AddIssueComment,
  AddMRComment,
  AddMRInlineComment,
  CreateIssue,
  EmptyParams,
  GitLabRateLimit,
  IssuesList,
  JobTrace,
  MergeMr,
  MergeRequestsList,
  RepoReadWithWslWake,
  ResolveMRDiscussion,
  RetryJob,
  UpdateIssue,
  UpdateMr,
  UpdateMrReviewers,
  UpdateMrState,
  WorkItemByPath,
  WorkItemDetails,
  WorkItemsList
} from '../../../../../../shared/rpc-contract/source-control/gitlab-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const GITLAB_METHODS = [
  defineMethod({
    name: 'gitlab.listMRs',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: MergeRequestsList,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.listMRs']> =>
      runtime.listGitLabRepoMRs(
        params.repo,
        params.state,
        params.page,
        params.perPage,
        params.query,
        params.involvement,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitlab.listWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemsList,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.listWorkItems']> =>
      runtime.listGitLabRepoWorkItems(
        params.repo,
        params.state,
        params.page,
        params.perPage,
        params.query,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitlab.listIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: IssuesList,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.listIssues']> => {
      const normalized = normalizeGitLabIssueListArgs(params)
      return runtime.listGitLabRepoIssues(
        params.repo,
        normalized.state,
        normalized.assignee,
        normalized.limit,
        normalized.page,
        // Raw, so the runtime command can reject an oversized query.
        params.query,
        params.wakeWslDistro === true
      )
    }
  }),
  defineMethod({
    name: 'gitlab.todos',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoReadWithWslWake,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.todos']> =>
      runtime.listGitLabRepoTodos(params.repo, params.wakeWslDistro === true)
  }),
  defineMethod({
    name: 'gitlab.diagnoseAuth',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: EmptyParams,
    handler: async (_params, { runtime }): Promise<RpcResultByMethod['gitlab.diagnoseAuth']> =>
      runtime.diagnoseGitLabAuth()
  }),
  defineMethod({
    name: 'gitlab.rateLimit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: GitLabRateLimit,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.rateLimit']> =>
      runtime.getGitLabRateLimit(params)
  }),
  defineMethod({
    name: 'gitlab.listLabels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoReadWithWslWake,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.listLabels']> =>
      runtime.listGitLabRepoLabels(params.repo, params.wakeWslDistro)
  }),
  defineMethod({
    name: 'gitlab.listAssignableUsers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoReadWithWslWake,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['gitlab.listAssignableUsers']> =>
      runtime.listGitLabRepoAssignableUsers(params.repo, params.wakeWslDistro)
  }),
  defineMethod({
    name: 'gitlab.createIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CreateIssue,
    handler: (params, context): Promise<RpcResultByMethod['gitlab.createIssue']> =>
      rememberClientWrite('gitlab.createIssue', params.clientWriteId, context, () =>
        context.runtime.createGitLabRepoIssue(params.repo, params.title, params.body)
      )
  }),
  defineMethod({
    name: 'gitlab.updateIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: UpdateIssue,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.updateIssue']> =>
      runtime.updateGitLabRepoIssue(params.repo, params.number, params.updates, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.addIssueComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddIssueComment,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.addIssueComment']> =>
      runtime.addGitLabRepoIssueComment(params.repo, params.number, params.body, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.addMRComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddMRComment,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.addMRComment']> =>
      runtime.addGitLabRepoMRComment(params.repo, params.iid, params.body, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.addMRInlineComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddMRInlineComment,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.addMRInlineComment']> =>
      runtime.addGitLabRepoMRInlineComment(params.repo, params.iid, params.input, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.resolveMRDiscussion',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ResolveMRDiscussion,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['gitlab.resolveMRDiscussion']> =>
      runtime.resolveGitLabRepoMRDiscussion(
        params.repo,
        params.iid,
        params.discussionId,
        params.resolved,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.jobTrace',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: JobTrace,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.jobTrace']> => {
      const result = await runtime.getGitLabRepoJobTrace(
        params.repo,
        params.jobId,
        params.projectRef
      )
      return params.logExcerpt ? toGitLabJobLogExcerptResult(result) : result
    }
  }),
  defineMethod({
    name: 'gitlab.retryJob',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RetryJob,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.retryJob']> =>
      runtime.retryGitLabRepoJob(params.repo, params.jobId, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.mergeMR',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: MergeMr,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.mergeMR']> =>
      runtime.mergeGitLabRepoMR(
        params.repo,
        params.iid,
        params.method,
        params.projectRef,
        params.expectedHeadSha
      )
  }),
  defineMethod({
    name: 'gitlab.updateMRState',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: UpdateMrState,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.updateMRState']> =>
      runtime.updateGitLabRepoMRState(params.repo, params.iid, params.state, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.updateMR',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: UpdateMr,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.updateMR']> =>
      runtime.updateGitLabRepoMR(params.repo, params.iid, params.updates, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.updateMRReviewers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: UpdateMrReviewers,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.updateMRReviewers']> =>
      runtime.updateGitLabRepoMRReviewers(
        params.repo,
        params.iid,
        params.reviewerIds,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.workItemDetails',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemDetails,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.workItemDetails']> =>
      runtime.getGitLabRepoWorkItemDetails(
        params.repo,
        params.iid,
        params.type,
        params.projectRef,
        params.includeReviewDetails,
        params.markViewerComments,
        params.wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'gitlab.workItemByPath',
    permission: 'workspace',
    share: 'not-shared',
    // Lets the mobile Smart picker resolve a pasted GitLab URL to an exact issue or MR.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemByPath,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['gitlab.workItemByPath']> =>
      runtime.getGitLabRepoWorkItemByPath(
        params.repo,
        { host: params.host, path: params.path },
        params.iid,
        params.type
      )
  })
]
