import { callGitHubTargetOperation } from '@/lib/work-items/github/github-work-item-target-request'
import { requireActiveEnvironment } from '../../runtime/client/web-runtime-session'
import { requireGitHubWorkItemTargetDetails } from '../../../../../shared/github/work-items/work-item-target'
import { shouldAcceptMergedFallbackPR } from '../../../../../shared/github/pull-requests/refresh/pr-branch-fallback-rule'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { translate } from '@/i18n/i18n'
import { GITHUB_WEB_RPC_METHODS, type WebGitHubRuntimeMethod } from './web-github-routes'

import { mapRepoPathArg } from '@/runtime/source-control/forge/runtime-repo-selector-params'
import { callRuntimeResult, getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import { noopUnsubscribe } from '../web-storage'

export type WebGitHubApi = NonNullable<PreloadApi['gh']>

export type WebGitHubResult<K extends keyof WebGitHubApi> = Awaited<
  ReturnType<NonNullable<WebGitHubApi[K]>>
>

/** Expose the same GitHub/Actions API surface to web clients through authenticated runtime RPC. */
export function createGitHubApi(): WebGitHubApi {
  const route = <Result>(method: WebGitHubRuntimeMethod, args?: unknown): Promise<Result> =>
    callRuntimeResult<Result>(method, mapRepoPathArg(args))
  const githubApi = {
    /** Read artifact metadata using the caller’s registered repository, run and account context. */
    actionsArtifacts: (args) =>
      route<WebGitHubResult<'actionsArtifacts'>>(GITHUB_WEB_RPC_METHODS.actionsArtifacts, args),
    /** Acquire an owner-bound archive; the returned transfer must be released after save or cancellation. */
    startActionsArtifactDownload: (args) =>
      route<WebGitHubResult<'startActionsArtifactDownload'>>(
        GITHUB_WEB_RPC_METHODS.startActionsArtifactDownload,
        args
      ),
    /** Read a bounded archive chunk using the original transfer’s repository and account context. */
    readActionsArtifactChunk: (args) =>
      route<WebGitHubResult<'readActionsArtifactChunk'>>(
        GITHUB_WEB_RPC_METHODS.readActionsArtifactChunk,
        args
      ),
    /** Release retained archive storage using the original transfer owner, including after failed saves. */
    releaseActionsArtifactDownload: (args) =>
      route<WebGitHubResult<'releaseActionsArtifactDownload'>>(
        GITHUB_WEB_RPC_METHODS.releaseActionsArtifactDownload,
        args
      ),

    /** Read a filtered run page on the registered repository’s execution host and account. */
    actionsRuns: (args) =>
      route<WebGitHubResult<'actionsRuns'>>(GITHUB_WEB_RPC_METHODS.actionsRuns, args),
    /** Read a workflow page using the same repository owner as run browsing. */
    actionsWorkflows: (args) =>
      route<WebGitHubResult<'actionsWorkflows'>>(GITHUB_WEB_RPC_METHODS.actionsWorkflows, args),
    /** Read jobs for the selected run attempt and page using its pinned repository owner. */
    actionsRunDetails: (args) =>
      route<WebGitHubResult<'actionsRunDetails'>>(GITHUB_WEB_RPC_METHODS.actionsRunDetails, args),
    viewer: () => Promise.resolve(null),
    repoSlug: (args) => route<WebGitHubResult<'repoSlug'>>(GITHUB_WEB_RPC_METHODS.repoSlug, args),
    repoUpstream: (args) =>
      route<WebGitHubResult<'repoUpstream'>>(GITHUB_WEB_RPC_METHODS.repoUpstream, args),
    prForBranch: ({ wakeWslDistro: _wake, ...args }) =>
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
    workItem: (args) => route<WebGitHubResult<'workItem'>>(GITHUB_WEB_RPC_METHODS.workItem, args),
    workItemByOwnerRepo: ({ repo: ownerRepo, ...args }) =>
      route<WebGitHubResult<'workItemByOwnerRepo'>>(GITHUB_WEB_RPC_METHODS.workItemByOwnerRepo, {
        ...args,
        ownerRepo
      }),
    workItemDetails: async ({ ownerRepo, canonical = false, expectedGhAccount, ...args }) => {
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
    prFileContents: (args) =>
      route<WebGitHubResult<'prFileContents'>>(GITHUB_WEB_RPC_METHODS.prFileContents, args),
    listIssues: (args) =>
      route<WebGitHubResult<'listIssues'>>(GITHUB_WEB_RPC_METHODS.listIssues, args),
    createIssue: (args) =>
      route<WebGitHubResult<'createIssue'>>(GITHUB_WEB_RPC_METHODS.createIssue, args),
    countWorkItems: ({ wakeWslDistro: _wake, ...args }) =>
      route<WebGitHubResult<'countWorkItems'>>(GITHUB_WEB_RPC_METHODS.countWorkItems, args),
    listWorkItems: ({ wakeWslDistro: _wake, ...args }) =>
      route<WebGitHubResult<'listWorkItems'>>(GITHUB_WEB_RPC_METHODS.listWorkItems, args),
    // The host gates its own WSL reads; the wake hint is for local IPC only.
    prChecks: ({ wakeWslDistro: _wake, ...args }) =>
      route<WebGitHubResult<'prChecks'>>(GITHUB_WEB_RPC_METHODS.prChecks, args),
    prCheckDetails: (args) =>
      route<WebGitHubResult<'prCheckDetails'>>(GITHUB_WEB_RPC_METHODS.prCheckDetails, args),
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
    listLabels: ({ ownerRepo, expectedGhAccount, ...args }) =>
      callGitHubTargetOperation<WebGitHubResult<'listLabels'>>({
        target: { kind: 'environment', environmentId: requireActiveEnvironment().id },
        ownerRepo,
        expectedGhAccount,
        method: GITHUB_WEB_RPC_METHODS.listLabels,
        params: { ...args, repo: args.repoId ? `id:${args.repoId}` : args.repoPath },
        local: (exact) => route(GITHUB_WEB_RPC_METHODS.listLabels, { ...args, ...exact })
      }),
    listAssignableUsers: ({ ownerRepo, expectedGhAccount, ...args }) =>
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
