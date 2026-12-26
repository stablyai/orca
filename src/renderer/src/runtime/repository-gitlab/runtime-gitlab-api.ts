import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { PreloadApi } from '../../../../preload/api-types'
import {
  GITLAB_ISSUE_SEARCH_RUNTIME_CAPABILITY,
  GITLAB_ISSUE_SEARCH_UPDATE_REQUIRED_MESSAGE,
  GITLAB_MARK_MR_DRAFT_RUNTIME_CAPABILITY,
  GITLAB_MARK_MR_DRAFT_UPDATE_REQUIRED_MESSAGE,
  GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY,
  GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE,
  GITLAB_MR_APPROVAL_RUNTIME_CAPABILITY,
  GITLAB_MR_APPROVAL_UPDATE_REQUIRED_MESSAGE
} from '#shared/source-control/runtime/source-control-runtime-capabilities'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import {
  GITLAB_WEB_RPC_METHODS,
  type WebGitLabRuntimeMethod
} from '@/web/preload-api/gitlab/web-gitlab-routes'
import { mapRepoPathArg } from '../source-control/forge/runtime-repo-selector-params'
import { translate } from '@/i18n/i18n'

export type GitLabApi = NonNullable<PreloadApi['gl']>

/** Thrown by a transport whose runtime answered that it lacks a call's required capability. */
export class RuntimeCapabilityMissingError extends Error {}

type RuntimeGitLabTransport = {
  // A required capability is checked on the same runtime that then serves the call.
  call: <Method extends WebGitLabRuntimeMethod>(
    method: Method,
    params?: unknown,
    options?: { requiredCapability?: RuntimeCapability }
  ) => Promise<RpcResultByMethod[Method]>
}

/** The `gl` API spoken over runtime RPC to the server that owns the repo. */
export function createRuntimeGitLabApi(transport: RuntimeGitLabTransport): GitLabApi {
  const route = <Method extends WebGitLabRuntimeMethod>(
    method: Method,
    args?: unknown
  ): Promise<RpcResultByMethod[Method]> => transport.call(method, mapRepoPathArg(args))

  return {
    viewer: () => Promise.resolve(null),
    diagnoseAuth: () => route(GITLAB_WEB_RPC_METHODS.diagnoseAuth),
    rateLimit: (args) => route(GITLAB_WEB_RPC_METHODS.rateLimit, args),
    projectSlug: () => Promise.resolve(null),
    mrForBranch: () => Promise.resolve(null),
    mr: () => Promise.resolve(null),
    listMRs: async (args) => {
      if (!args.involvement) {
        return route(GITLAB_WEB_RPC_METHODS.listMRs, args)
      }
      try {
        return await transport.call(GITLAB_WEB_RPC_METHODS.listMRs, mapRepoPathArg(args), {
          requiredCapability: GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY
        })
      } catch (error) {
        if (!(error instanceof RuntimeCapabilityMissingError)) {
          throw error
        }
        return {
          items: [],
          page: args.page ?? 1,
          perPage: args.perPage ?? 20,
          totalCount: 0,
          totalPages: 0,
          error: { type: 'unknown', message: GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE }
        }
      }
    },
    listWorkItems: (args) => route(GITLAB_WEB_RPC_METHODS.listWorkItems, args),
    issue: () => Promise.resolve(null),
    listIssues: async (args) => {
      if (!args.query?.trim()) {
        return route(GITLAB_WEB_RPC_METHODS.listIssues, args)
      }
      try {
        return await transport.call(GITLAB_WEB_RPC_METHODS.listIssues, mapRepoPathArg(args), {
          requiredCapability: GITLAB_ISSUE_SEARCH_RUNTIME_CAPABILITY
        })
      } catch (error) {
        if (!(error instanceof RuntimeCapabilityMissingError)) {
          throw error
        }
        return {
          items: [],
          totalPages: 0,
          error: { type: 'unknown', message: GITLAB_ISSUE_SEARCH_UPDATE_REQUIRED_MESSAGE }
        }
      }
    },
    createIssue: (args) => route(GITLAB_WEB_RPC_METHODS.createIssue, args),
    updateIssue: (args) => route(GITLAB_WEB_RPC_METHODS.updateIssue, args),
    addIssueComment: (args) => route(GITLAB_WEB_RPC_METHODS.addIssueComment, args),
    listLabels: (args) => route(GITLAB_WEB_RPC_METHODS.listLabels, args),
    // Why empty: a host older than this RPC simply offers no reviewers.
    listAssignableUsers: (args) =>
      route(GITLAB_WEB_RPC_METHODS.listAssignableUsers, args).catch((error: unknown) => {
        if (isMethodMissing(error, HOSTS_BEFORE.v1_4_228)) {
          return []
        }
        throw error
      }),
    todos: (args) => route(GITLAB_WEB_RPC_METHODS.todos, args),
    // Why: the owner guard names a host as this client sees it; the server resolves the repo itself.
    // The host gates its reads: a poll (`background`) stays passive, an open or Refresh may wake.
    workItemDetails: ({ repoOwnerExecutionHostId: _owner, background, ...args }) =>
      route(GITLAB_WEB_RPC_METHODS.workItemDetails, {
        ...args,
        ...(background ? {} : { wakeWslDistro: true })
      }),
    closeMR: (args) =>
      route(GITLAB_WEB_RPC_METHODS.closeMR, {
        ...args,
        state: 'closed'
      }),
    reopenMR: (args) =>
      route(GITLAB_WEB_RPC_METHODS.reopenMR, {
        ...args,
        state: 'opened'
      }),
    mergeMR: (args) => route(GITLAB_WEB_RPC_METHODS.mergeMR, args),
    updateMR: async (args) => {
      if (args.updates.draft) {
        try {
          return await transport.call(GITLAB_WEB_RPC_METHODS.updateMR, mapRepoPathArg(args), {
            requiredCapability: GITLAB_MARK_MR_DRAFT_RUNTIME_CAPABILITY
          })
        } catch (error) {
          if (!(error instanceof RuntimeCapabilityMissingError)) {
            throw error
          }
          return { ok: false, error: GITLAB_MARK_MR_DRAFT_UPDATE_REQUIRED_MESSAGE }
        }
      }
      if (!args.updates.approval) {
        return route(GITLAB_WEB_RPC_METHODS.updateMR, args)
      }
      try {
        // An older runtime drops `approval` and still reports success.
        return await transport.call(GITLAB_WEB_RPC_METHODS.updateMR, mapRepoPathArg(args), {
          requiredCapability: GITLAB_MR_APPROVAL_RUNTIME_CAPABILITY
        })
      } catch (error) {
        if (!(error instanceof RuntimeCapabilityMissingError)) {
          throw error
        }
        return {
          ok: false,
          error: translate(
            'codeHost.errors.gitlab.approvalUpdateRequired',
            GITLAB_MR_APPROVAL_UPDATE_REQUIRED_MESSAGE
          )
        }
      }
    },
    updateMRReviewers: (args) => route(GITLAB_WEB_RPC_METHODS.updateMRReviewers, args),
    addMRComment: (args) => route(GITLAB_WEB_RPC_METHODS.addMRComment, args),
    addMRInlineComment: (args) => route(GITLAB_WEB_RPC_METHODS.addMRInlineComment, args),
    resolveMRDiscussion: (args) => route(GITLAB_WEB_RPC_METHODS.resolveMRDiscussion, args),
    jobTrace: (args) => route(GITLAB_WEB_RPC_METHODS.jobTrace, args),
    retryJob: (args) => route(GITLAB_WEB_RPC_METHODS.retryJob, args),
    workItemByPath: (args) => route(GITLAB_WEB_RPC_METHODS.workItemByPath, args)
  } satisfies GitLabApi
}
