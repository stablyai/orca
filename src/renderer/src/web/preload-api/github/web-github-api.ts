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
import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import { translate } from '@/i18n/i18n'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { GITHUB_WEB_RPC_METHODS, type WebGitHubRuntimeMethod } from './web-github-routes'

import { mapRepoPathArg } from '@/runtime/source-control/forge/runtime-repo-selector-params'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

export type WebGitHubApi = NonNullable<PreloadApi['gh']>

export type WebGitHubResult<K extends keyof WebGitHubApi> = Awaited<
  ReturnType<NonNullable<WebGitHubApi[K]>>
>

export function createGitHubApi(): WebGitHubApi {
  const route = <Method extends WebGitHubRuntimeMethod, Reply = RpcResultByMethod[Method]>(
    method: Method,
    args?: unknown
  ): Promise<NoInfer<Reply>> => callRuntimeResult<Reply>(method, mapRepoPathArg(args))
  const githubApi = {
    viewer: () => Promise.resolve(null),
    repoSlug: (args) => route(GITHUB_WEB_RPC_METHODS.repoSlug, args),
    repoUpstream: (args) => route(GITHUB_WEB_RPC_METHODS.repoUpstream, args),
    prForBranch: (args) =>
      route<'github.prForBranch', WebGitHubResult<'prForBranch'>>(
        GITHUB_WEB_RPC_METHODS.prForBranch,
        args
      ),
    refreshPRNow: async ({ candidate, reason, userRefresh }) => {
      const acceptMergedFallbackPR = shouldAcceptMergedFallbackPR(candidate)
      const pr = await route<'github.prForBranch', WebGitHubResult<'prForBranch'>>(
        GITHUB_WEB_RPC_METHODS.prForBranch,
        {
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
        }
      )
      return pr
        ? { kind: 'found', pr, fetchedAt: Date.now() }
        : { kind: 'no-pr', fetchedAt: Date.now() }
    },
    enqueuePRRefresh: () => Promise.resolve(false),
    reportVisiblePRRefreshCandidates: () => Promise.resolve(false),
    onPRRefreshEvent: () => noopUnsubscribe,
    issue: (args) => route(GITHUB_WEB_RPC_METHODS.issue, args),
    workItem: ({ wakeWslDistro: _wake, ...args }) => route(GITHUB_WEB_RPC_METHODS.workItem, args),
    workItemByOwnerRepo: ({ repo: ownerRepo, wakeWslDistro: _wake, ...args }) =>
      route(GITHUB_WEB_RPC_METHODS.workItemByOwnerRepo, {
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
      const details = await callGitHubTargetOperation({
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
      route(GITHUB_WEB_RPC_METHODS.prFileContents, args),
    listIssues: (args) => route(GITHUB_WEB_RPC_METHODS.listIssues, args),
    createIssue: (args) => route(GITHUB_WEB_RPC_METHODS.createIssue, args),
    // The host honors a user act's wake for these reads; older hosts drop it.
    countWorkItems: (args) => route(GITHUB_WEB_RPC_METHODS.countWorkItems, args),
    listWorkItems: (args) => route(GITHUB_WEB_RPC_METHODS.listWorkItems, args),
    prChecks: (args) => route(GITHUB_WEB_RPC_METHODS.prChecks, args),
    prCheckDetails: (args) => route(GITHUB_WEB_RPC_METHODS.prCheckDetails, args),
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
        if (isRefusedByHost(err)) {
          return { ok: false, error: GITHUB_RERUN_PR_CHECK_UPDATE_REQUIRED_MESSAGE }
        }
        throw err
      }
    },
    rerunPRChecks: (args) => route(GITHUB_WEB_RPC_METHODS.rerunPRChecks, args),
    prComments: (args) => route(GITHUB_WEB_RPC_METHODS.prComments, args),
    setPRCommentReaction: (args) => route(GITHUB_WEB_RPC_METHODS.setPRCommentReaction, args),
    resolveReviewThread: (args) => route(GITHUB_WEB_RPC_METHODS.resolveReviewThread, args),
    setPRFileViewed: ({ expectedGhAccount, ...args }) =>
      expectedGhAccount === undefined
        ? route(GITHUB_WEB_RPC_METHODS.setPRFileViewed, args)
        : callGitHubTargetOperation({
            target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
            expectedGhAccount,
            method: GITHUB_WEB_RPC_METHODS.setPRFileViewed,
            params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
            local: (exact) => route(GITHUB_WEB_RPC_METHODS.setPRFileViewed, { ...args, ...exact })
          }),
    updatePRTitle: (args) => route(GITHUB_WEB_RPC_METHODS.updatePRTitle, args),
    mergePR: (args) => route(GITHUB_WEB_RPC_METHODS.mergePR, args),
    markPRReadyForReview: async (args) => {
      const status = await getRemoteRuntimeStatus().catch(() => null)
      if (!status?.capabilities?.includes(GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY)) {
        return { ok: false, error: GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE }
      }
      return route(GITHUB_WEB_RPC_METHODS.markPRReadyForReview, args)
    },
    setPRAutoMerge: (args) => route(GITHUB_WEB_RPC_METHODS.setPRAutoMerge, args),
    updatePRState: (args) => route(GITHUB_WEB_RPC_METHODS.updatePRState, args),
    requestPRReviewers: (args) => route(GITHUB_WEB_RPC_METHODS.requestPRReviewers, args),
    removePRReviewers: (args) => route(GITHUB_WEB_RPC_METHODS.removePRReviewers, args),
    submitPRReview: async (args) => {
      // Why: a failed status read surfaces as itself, not as "update the server".
      const status = await getRemoteRuntimeStatus()
      if (!status.capabilities?.includes(GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY)) {
        return { ok: false, error: GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE }
      }
      return route(GITHUB_WEB_RPC_METHODS.submitPRReview, args)
    },
    updateIssue: ({ ownerRepo, ...args }) =>
      callGitHubTargetOperation({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        method: GITHUB_WEB_RPC_METHODS.updateIssue,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.updateIssue, { ...args, ...exact })
      }),
    addIssueComment: (args) => route(GITHUB_WEB_RPC_METHODS.addIssueComment, args),
    addPRReviewCommentReply: (args) => route(GITHUB_WEB_RPC_METHODS.addPRReviewCommentReply, args),
    addPRReviewComment: (args) => route(GITHUB_WEB_RPC_METHODS.addPRReviewComment, args),
    listLabels: ({ ownerRepo, expectedGhAccount, wakeWslDistro: _wake, ...args }) =>
      callGitHubTargetOperation({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        expectedGhAccount,
        method: GITHUB_WEB_RPC_METHODS.listLabels,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.listLabels, { ...args, ...exact })
      }),
    listAssignableUsers: ({ ownerRepo, expectedGhAccount, wakeWslDistro: _wake, ...args }) =>
      callGitHubTargetOperation({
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
    rateLimit: (args) => route(GITHUB_WEB_RPC_METHODS.rateLimit, args),
    listBindableAccounts: (args) => route(GITHUB_WEB_RPC_METHODS.listBindableAccounts, args),
    validateAccountBinding: (args) => route(GITHUB_WEB_RPC_METHODS.validateAccountBinding, args),
    diagnoseAuth: () =>
      Promise.resolve({
        ok: false,
        message: translate('auto.web.web.preload.api.31bfe8ae1a', 'Unavailable in the web client.')
      } as never),
    listAccessibleProjects: (args) => route(GITHUB_WEB_RPC_METHODS.listAccessibleProjects, args),
    resolveProjectRef: (args) => route(GITHUB_WEB_RPC_METHODS.resolveProjectRef, args),
    listProjectViews: (args) => route(GITHUB_WEB_RPC_METHODS.listProjectViews, args),
    getProjectViewTable: (args) => route(GITHUB_WEB_RPC_METHODS.getProjectViewTable, args),
    projectWorkItemDetailsBySlug: (args) =>
      route(GITHUB_WEB_RPC_METHODS.projectWorkItemDetailsBySlug, args),
    updateProjectItemField: (args) => route(GITHUB_WEB_RPC_METHODS.updateProjectItemField, args),
    clearProjectItemField: (args) => route(GITHUB_WEB_RPC_METHODS.clearProjectItemField, args),
    updateIssueBySlug: (args) => route(GITHUB_WEB_RPC_METHODS.updateIssueBySlug, args),
    updatePullRequestBySlug: (args) => route(GITHUB_WEB_RPC_METHODS.updatePullRequestBySlug, args),
    addIssueCommentBySlug: (args) => route(GITHUB_WEB_RPC_METHODS.addIssueCommentBySlug, args),
    updateIssueCommentBySlug: (args) =>
      route(GITHUB_WEB_RPC_METHODS.updateIssueCommentBySlug, args),
    deleteIssueCommentBySlug: (args) =>
      route(GITHUB_WEB_RPC_METHODS.deleteIssueCommentBySlug, args),
    listLabelsBySlug: (args) => route(GITHUB_WEB_RPC_METHODS.listLabelsBySlug, args),
    listAssignableUsersBySlug: (args) =>
      route(GITHUB_WEB_RPC_METHODS.listAssignableUsersBySlug, args),
    listIssueTypesBySlug: (args) => route(GITHUB_WEB_RPC_METHODS.listIssueTypesBySlug, args),
    updateIssueTypeBySlug: (args) => route(GITHUB_WEB_RPC_METHODS.updateIssueTypeBySlug, args)
  } satisfies WebGitHubApi

  return githubApi
}
