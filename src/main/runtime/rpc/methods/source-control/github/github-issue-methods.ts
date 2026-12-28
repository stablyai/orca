import { defineMethod } from '../../../core'
import { UploadGitHubAttachment } from '../../../../../../shared/rpc-contract/github/github-attachment-params'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { claimClipboardImageUpload } from '../../clipboard/clipboard'
import {
  CreateIssue,
  Issue,
  IssueComment,
  UpdateIssue
} from '../../../../../../shared/rpc-contract/github/github-issue-params'

export const GITHUB_ISSUE_METHODS = [
  defineMethod({
    name: 'github.uploadAttachment',
    permission: 'workspace',
    share: 'not-shared',
    params: UploadGitHubAttachment,
    handler: (params, ctx) =>
      ctx.runtime.uploadGitHubAttachment(
        params,
        claimClipboardImageUpload(params.uploadId, ctx),
        ctx.signal
      )
  }),
  defineMethod({
    name: 'github.issue',
    permission: 'workspace',
    share: 'not-shared',
    params: Issue,
    handler: async (params, { runtime }) =>
      runtime.getRepoIssue(params.repo, params.number, params.ownerRepo)
  }),
  defineMethod({
    name: 'github.createIssue',
    permission: 'workspace',
    share: 'not-shared',
    params: CreateIssue,
    handler: (params, context) =>
      rememberClientWrite('github.createIssue', params.clientWriteId, context, async () => {
        const { runtime } = context
        const fields =
          params.labels !== undefined || params.assignees !== undefined
            ? { labels: params.labels, assignees: params.assignees }
            : undefined
        return fields
          ? runtime.createRepoIssue(params.repo, params.title, params.body, fields)
          : runtime.createRepoIssue(params.repo, params.title, params.body)
      })
  }),
  defineMethod({
    name: 'github.updateIssue',
    permission: 'workspace',
    share: 'not-shared',
    params: UpdateIssue,
    handler: async (params, { runtime }) =>
      runtime.updateRepoIssue(
        params.repo,
        params.number,
        params.updates,
        ...(params.ownerRepo ? ([params.ownerRepo] as const) : ([] as const))
      )
  }),
  defineMethod({
    name: 'github.addIssueComment',
    permission: 'workspace',
    share: 'not-shared',
    params: IssueComment,
    handler: async (params, { runtime }) =>
      params.type
        ? runtime.addRepoIssueComment(
            params.repo,
            params.number,
            params.body,
            params.prRepo ?? null,
            params.type
          )
        : runtime.addRepoIssueComment(
            params.repo,
            params.number,
            params.body,
            params.prRepo ?? null
          )
  })
]
