import { defineMethod } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import {
  AddIssueComment,
  AddMRComment,
  AddMRInlineComment
} from '#shared/rpc-contract/source-control/gitlab-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const GITLAB_COMMENT_METHODS = [
  defineMethod({
    name: 'gitlab.addIssueComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddIssueComment,
    handler: (params, context): Promise<RpcResultByMethod['gitlab.addIssueComment']> =>
      rememberClientWrite('gitlab.addIssueComment', params.clientWriteId, context, () =>
        context.runtime.addGitLabRepoIssueComment(
          params.repo,
          params.number,
          params.body,
          params.projectRef
        )
      )
  }),
  defineMethod({
    name: 'gitlab.addMRComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddMRComment,
    handler: (params, context): Promise<RpcResultByMethod['gitlab.addMRComment']> =>
      rememberClientWrite('gitlab.addMRComment', params.clientWriteId, context, () =>
        context.runtime.addGitLabRepoMRComment(
          params.repo,
          params.iid,
          params.body,
          params.projectRef
        )
      )
  }),
  defineMethod({
    name: 'gitlab.addMRInlineComment',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AddMRInlineComment,
    handler: (params, context): Promise<RpcResultByMethod['gitlab.addMRInlineComment']> =>
      rememberClientWrite('gitlab.addMRInlineComment', params.clientWriteId, context, () =>
        context.runtime.addGitLabRepoMRInlineComment(
          params.repo,
          params.iid,
          params.input,
          params.projectRef
        )
      )
  })
]
