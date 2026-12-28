import { callGitHubTargetOperation } from '@/lib/work-items/github/github-work-item-target-request'
import { requireActiveEnvironment } from '../../runtime/client/web-runtime-session'
import { requireGitHubWorkItemTargetDetails } from '../../../../../shared/github/work-items/work-item-target'
import { shouldAcceptMergedFallbackPR } from '../../../../../shared/github/pull-requests/refresh/pr-branch-fallback-rule'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE,
  GITHUB_RERUN_PR_CHECK_RUNTIME_CAPABILITY,
  GITHUB_RERUN_PR_CHECK_UPDATE_REQUIRED_MESSAGE,
  GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
  GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { translate } from '@/i18n/i18n'
import { GITHUB_WEB_RPC_METHODS, type WebGitHubRuntimeMethod } from './web-github-routes'

import { mapRepoPathArg } from '@/runtime/source-control/forge/runtime-repo-selector-params'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

export type WebGitHubApi = NonNullable<PreloadApi['gh']>

export type WebGitHubResult<K extends keyof WebGitHubApi> = Awaited<
  ReturnType<NonNullable<WebGitHubApi[K]>>
>

export function createGitHubApi(): WebGitHubApi {
  const route = <Result>(method: WebGitHubRuntimeMethod, args?: unknown): Promise<Result> =>
    callRuntimeResult<Result>(method, mapRepoPathArg(args))
  const githubApi = {
    viewer: () => Promise.resolve(null),
    repoSlug: (args) => route<WebGitHubResult<'repoSlug'>>(GITHUB_WEB_RPC_METHODS.repoSlug, args),
    repoUpstream: (args) =>
      route<WebGitHubResult<'repoUpstream'>>(GITHUB_WEB_RPC_METHODS.repoUpstream, args),
    prForBranch: (args) =>
      route<WebGitHubResult<'prForBranch'>>(GITHUB_WEB_RPC_METHODS.prForBranch, args),
    refreshPRNow: async ({ candidate, reason, userRefresh }) => {
      const acceptMergedFallbackPR = shouldAcceptMergedFallbackPR(candidate)
      const pr = await route<WebGitHubResult<'prForBranch'>>(GITHUB_WEB_RPC_METHODS.prForBranch, {
        repoPath: candidate.repoPath,
        repoId: candidate.repoId,
        branch: candidate.branch,
        linkedPRNumber: candidate.linkedPRNumber ?? null,
        ...(candidate.linkedPRUrl ? { linkedPRUrl: candidate.linkedPRUrl } : {}),
        fallbackPRNumber: candidate.fallbackPRNumber ?? null,
        currentHeadOid: candidate.currentHeadOid ?? null,
        ...(reason ? { reason } : {}),
        ...(userRefresh === true ? { userRefresh: true } : {}),
        ...(reason === 'manual' ? { wakeWslDistro: true } : {}),
        ...(acceptMergedFallbackPR ? { acceptMergedFallbackPR: true } : {})
      })
      return pr
        ? { kind: 'found', pr, fetchedAt: Date.now() }
        : { kind: 'no-pr', fetchedAt: Date.now() }
    },
    enqueuePRRefresh: () => Promise.resolve(false),
    reportVisiblePRRefreshCandidates: () => Promise.resolve(false),
    onPRRefreshEvent: () => noopUnsubscribe,
    issue: (args) => route<WebGitHubResult<'issue'>>(GITHUB_WEB_RPC_METHODS.issue, args),
    workItem: ({ wakeWslDistro: _wake, ...args }) =>
      route<WebGitHubResult<'workItem'>>(GITHUB_WEB_RPC_METHODS.workItem, args),
    workItemByOwnerRepo: ({ repo: ownerRepo, wakeWslDistro: _wake, ...args }) =>
      route<WebGitHubResult<'workItemByOwnerRepo'>>(GITHUB_WEB_RPC_METHODS.workItemByOwnerRepo, {
        ...args,
        ownerRepo
      }),
    workItemDetails: async ({
      ownerRepo,
      canonical = false,
      expectedGhAccount,
      wakeWslDistro: _wake,
      ...args
    }) => {
      const details = await callGitHubTargetOperation<WebGitHubResult<'workItemDetails'>>({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        expectedGhAccount,
        canonical,
        read: true,
        method: GITHUB_WEB_RPC_METHODS.workItemDetails,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.workItemDetails, { ...args, ...exact })
      })
      return ownerRepo && args.type
        ? requireGitHubWorkItemTargetDetails(details, {
            repository: ownerRepo,
            type: args.type,
            number: args.number
          })
        : details
    },
    notifyWorkItemMutated: () => Promise.resolve(false),
    prFileContents: ({ wakeWslDistro: _wake, ...args }) =>
      route<WebGitHubResult<'prFileContents'>>(GITHUB_WEB_RPC_METHODS.prFileContents, args),
    listIssues: (args) =>
      route<WebGitHubResult<'listIssues'>>(GITHUB_WEB_RPC_METHODS.listIssues, args),
    createIssue: (args) =>
      route<WebGitHubResult<'createIssue'>>(GITHUB_WEB_RPC_METHODS.createIssue, args),
    // The host honors a user act's wake for these reads; older hosts drop it.
    countWorkItems: (args) =>
      route<WebGitHubResult<'countWorkItems'>>(GITHUB_WEB_RPC_METHODS.countWorkItems, args),
    listWorkItems: (args) =>
      route<WebGitHubResult<'listWorkItems'>>(GITHUB_WEB_RPC_METHODS.listWorkItems, args),
    prChecks: (args) => route<WebGitHubResult<'prChecks'>>(GITHUB_WEB_RPC_METHODS.prChecks, args),
    prCheckDetails: (args) =>
      route<WebGitHubResult<'prCheckDetails'>>(GITHUB_WEB_RPC_METHODS.prCheckDetails, args),
    rerunPRCheck: async (args) => {
      const status = await getRemoteRuntimeStatus()
      if (!status.capabilities?.includes(GITHUB_RERUN_PR_CHECK_RUNTIME_CAPABILITY)) {
        return { ok: false, error: GITHUB_RERUN_PR_CHECK_UPDATE_REQUIRED_MESSAGE }
      }
      try {
        return await callRuntimeResult<WebGitHubResult<'rerunPRCheck'>>(
          GITHUB_WEB_RPC_METHODS.rerunPRCheck,
          mapRepoPathArg(args),
          30_000
        )
      } catch (err) {
        if (hasRuntimeRpcErrorCode(err, 'method_not_found')) {
          return { ok: false, error: GITHUB_RERUN_PR_CHECK_UPDATE_REQUIRED_MESSAGE }
        }
        throw err
      }
    },
    rerunPRChecks: (args) =>
      route<WebGitHubResult<'rerunPRChecks'>>(GITHUB_WEB_RPC_METHODS.rerunPRChecks, args),
    prComments: (args) =>
      route<WebGitHubResult<'prComments'>>(GITHUB_WEB_RPC_METHODS.prComments, args),
    setPRCommentReaction: (args) =>
      route<WebGitHubResult<'setPRCommentReaction'>>(
        GITHUB_WEB_RPC_METHODS.setPRCommentReaction,
        args
      ),
    resolveReviewThread: (args) =>
      route<WebGitHubResult<'resolveReviewThread'>>(
        GITHUB_WEB_RPC_METHODS.resolveReviewThread,
        args
      ),
    setPRFileViewed: ({ expectedGhAccount, ...args }) =>
      expectedGhAccount === undefined
        ? route<WebGitHubResult<'setPRFileViewed'>>(GITHUB_WEB_RPC_METHODS.setPRFileViewed, args)
        : callGitHubTargetOperation<WebGitHubResult<'setPRFileViewed'>>({
            target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
            expectedGhAccount,
            method: GITHUB_WEB_RPC_METHODS.setPRFileViewed,
            params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
            local: (exact) => route(GITHUB_WEB_RPC_METHODS.setPRFileViewed, { ...args, ...exact })
          }),
    updatePRTitle: (args) =>
      route<WebGitHubResult<'updatePRTitle'>>(GITHUB_WEB_RPC_METHODS.updatePRTitle, args),
    mergePR: (args) => route<WebGitHubResult<'mergePR'>>(GITHUB_WEB_RPC_METHODS.mergePR, args),
    markPRReadyForReview: async (args) => {
      const status = await getRemoteRuntimeStatus().catch(() => null)
      if (!status?.capabilities?.includes(GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY)) {
        return { ok: false, error: GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE }
      }
      return route<WebGitHubResult<'markPRReadyForReview'>>(
        GITHUB_WEB_RPC_METHODS.markPRReadyForReview,
        args
      )
    },
    setPRAutoMerge: (args) =>
      route<WebGitHubResult<'setPRAutoMerge'>>(GITHUB_WEB_RPC_METHODS.setPRAutoMerge, args),
    updatePRState: (args) =>
      route<WebGitHubResult<'updatePRState'>>(GITHUB_WEB_RPC_METHODS.updatePRState, args),
    requestPRReviewers: (args) =>
      route<WebGitHubResult<'requestPRReviewers'>>(GITHUB_WEB_RPC_METHODS.requestPRReviewers, args),
    removePRReviewers: (args) =>
      route<WebGitHubResult<'removePRReviewers'>>(GITHUB_WEB_RPC_METHODS.removePRReviewers, args),
    submitPRReview: async (args) => {
      // Why: a failed status read surfaces as itself, not as "update the server".
      const status = await getRemoteRuntimeStatus()
      if (!status.capabilities?.includes(GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY)) {
        return { ok: false, error: GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE }
      }
      return route<WebGitHubResult<'submitPRReview'>>(GITHUB_WEB_RPC_METHODS.submitPRReview, args)
    },
    updateIssue: ({ ownerRepo, ...args }) =>
      callGitHubTargetOperation<WebGitHubResult<'updateIssue'>>({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        method: GITHUB_WEB_RPC_METHODS.updateIssue,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.updateIssue, { ...args, ...exact })
      }),
    addIssueComment: (args) =>
      route<WebGitHubResult<'addIssueComment'>>(GITHUB_WEB_RPC_METHODS.addIssueComment, args),
    addPRReviewCommentReply: (args) =>
      route<WebGitHubResult<'addPRReviewCommentReply'>>(
        GITHUB_WEB_RPC_METHODS.addPRReviewCommentReply,
        args
      ),
    addPRReviewComment: (args) =>
      route<WebGitHubResult<'addPRReviewComment'>>(GITHUB_WEB_RPC_METHODS.addPRReviewComment, args),
    listLabels: ({ ownerRepo, expectedGhAccount, wakeWslDistro: _wake, ...args }) =>
      callGitHubTargetOperation<WebGitHubResult<'listLabels'>>({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        expectedGhAccount,
        method: GITHUB_WEB_RPC_METHODS.listLabels,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.listLabels, { ...args, ...exact })
      }),
    listAssignableUsers: ({ ownerRepo, expectedGhAccount, wakeWslDistro: _wake, ...args }) =>
      callGitHubTargetOperation<WebGitHubResult<'listAssignableUsers'>>({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        expectedGhAccount,
        method: GITHUB_WEB_RPC_METHODS.listAssignableUsers,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.listAssignableUsers, { ...args, ...exact })
      }),
    onWorkItemMutated: () => noopUnsubscribe,
    checkOrcaStarred: () => Promise.resolve(null),
    starOrca: () => Promise.resolve(false),
    rateLimit: (args) =>
      route<WebGitHubResult<'rateLimit'>>(GITHUB_WEB_RPC_METHODS.rateLimit, args),
    listBindableAccounts: (args) =>
      route<WebGitHubResult<'listBindableAccounts'>>(
        GITHUB_WEB_RPC_METHODS.listBindableAccounts,
        args
      ),
    validateAccountBinding: (args) =>
      route<WebGitHubResult<'validateAccountBinding'>>(
        GITHUB_WEB_RPC_METHODS.validateAccountBinding,
        args
      ),
    diagnoseAuth: () =>
      Promise.resolve({
        ok: false,
        message: translate('auto.web.web.preload.api.31bfe8ae1a', 'Unavailable in the web client.')
      } as never),
    listAccessibleProjects: (args) =>
      route<WebGitHubResult<'listAccessibleProjects'>>(
        GITHUB_WEB_RPC_METHODS.listAccessibleProjects,
        args
      ),
    resolveProjectRef: (args) =>
      route<WebGitHubResult<'resolveProjectRef'>>(GITHUB_WEB_RPC_METHODS.resolveProjectRef, args),
    listProjectViews: (args) =>
      route<WebGitHubResult<'listProjectViews'>>(GITHUB_WEB_RPC_METHODS.listProjectViews, args),
    getProjectViewTable: (args) =>
      route<WebGitHubResult<'getProjectViewTable'>>(
        GITHUB_WEB_RPC_METHODS.getProjectViewTable,
        args
      ),
    projectWorkItemDetailsBySlug: (args) =>
      route<WebGitHubResult<'projectWorkItemDetailsBySlug'>>(
        GITHUB_WEB_RPC_METHODS.projectWorkItemDetailsBySlug,
        args
      ),
    updateProjectItemField: (args) =>
      route<WebGitHubResult<'updateProjectItemField'>>(
        GITHUB_WEB_RPC_METHODS.updateProjectItemField,
        args
      ),
    clearProjectItemField: (args) =>
      route<WebGitHubResult<'clearProjectItemField'>>(
        GITHUB_WEB_RPC_METHODS.clearProjectItemField,
        args
      ),
    updateIssueBySlug: (args) =>
      route<WebGitHubResult<'updateIssueBySlug'>>(GITHUB_WEB_RPC_METHODS.updateIssueBySlug, args),
    updatePullRequestBySlug: (args) =>
      route<WebGitHubResult<'updatePullRequestBySlug'>>(
        GITHUB_WEB_RPC_METHODS.updatePullRequestBySlug,
        args
      ),
    addIssueCommentBySlug: (args) =>
      route<WebGitHubResult<'addIssueCommentBySlug'>>(
        GITHUB_WEB_RPC_METHODS.addIssueCommentBySlug,
        args
      ),
    updateIssueCommentBySlug: (args) =>
      route<WebGitHubResult<'updateIssueCommentBySlug'>>(
        GITHUB_WEB_RPC_METHODS.updateIssueCommentBySlug,
        args
      ),
    deleteIssueCommentBySlug: (args) =>
      route<WebGitHubResult<'deleteIssueCommentBySlug'>>(
        GITHUB_WEB_RPC_METHODS.deleteIssueCommentBySlug,
        args
      ),
    listLabelsBySlug: (args) =>
      route<WebGitHubResult<'listLabelsBySlug'>>(GITHUB_WEB_RPC_METHODS.listLabelsBySlug, args),
    listAssignableUsersBySlug: (args) =>
      route<WebGitHubResult<'listAssignableUsersBySlug'>>(
        GITHUB_WEB_RPC_METHODS.listAssignableUsersBySlug,
        args
      ),
    listIssueTypesBySlug: (args) =>
      route<WebGitHubResult<'listIssueTypesBySlug'>>(
        GITHUB_WEB_RPC_METHODS.listIssueTypesBySlug,
        args
      ),
    updateIssueTypeBySlug: (args) =>
      route<WebGitHubResult<'updateIssueTypeBySlug'>>(
        GITHUB_WEB_RPC_METHODS.updateIssueTypeBySlug,
        args
      )
  } satisfies WebGitHubApi

  return githubApi
}
