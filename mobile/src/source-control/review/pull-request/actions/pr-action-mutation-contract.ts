import type { GitHubPRMergeMethod } from '#shared/github/pull-requests/pull-request-types'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { GitHubPrMutationOutcome } from '../../github-operations/github-pr-mutation-outcome'
import type { GitHubPrRepoSlug } from '../../github-operations/github-pr-repo-slug'
import type { PrSidebarProvider } from '../mobile-pr-sidebar-state'

export type PrActionBusyKey =
  | { kind: 'merge' }
  | { kind: 'autoMerge' }
  | { kind: 'state' }
  | { kind: 'reviewer'; login: string }
  | { kind: 'rerun' }

export function reviewerLoginKey(login: string): string {
  return login.trim().toLowerCase()
}

export function busyKeyEquals(a: PrActionBusyKey | null, b: PrActionBusyKey): boolean {
  if (!a || a.kind !== b.kind) {
    return false
  }
  if (a.kind === 'reviewer' && b.kind === 'reviewer') {
    return reviewerLoginKey(a.login) === reviewerLoginKey(b.login)
  }
  return true
}

export type PrActionsEngineConfig = {
  mutations: PrActionMutations
  provider?: PrSidebarProvider
  prNumber: number
  prRepo?: GitHubPrRepoSlug | null
  gitlabProject?: GitLabProjectRef | null
  /** Commit SHA of the checks currently shown; clears stale rerun errors when checks advance. */
  checksHeadSha?: string | null
  /** Re-reads what the settled action changed. */
  refetch: (action: PrActionBusyKey) => void | Promise<void>
  onChange: () => void
}

export function prActionsIdentity(cfg: PrActionsEngineConfig): string {
  const provider = cfg.provider ?? 'github'
  const repo =
    provider === 'gitlab'
      ? cfg.gitlabProject
        ? `${cfg.gitlabProject.host}/${cfg.gitlabProject.path}`
        : ''
      : cfg.prRepo
        ? githubRepoIdentityKey(cfg.prRepo)
        : ''
  return `${provider}:${cfg.prNumber}:${repo}`
}

export type PrActionMutations = {
  mergePR: (args: {
    prNumber: number
    method?: GitHubPRMergeMethod
    /** The user picked `method`; a preselected one leaves a GitLab merge request's squash option alone. */
    methodChosen?: boolean
    prRepo?: GitHubPrRepoSlug | null
    /** The PR head on screen; the host refuses the merge if the PR moved past it; a GitLab rebase checks just before. */
    expectedHeadSha?: string | null
    /** The branch the sheet said it merges into; the GitHub host refuses a merge that lands elsewhere. */
    expectedBaseRefName?: string | null
  }) => Promise<GitHubPrMutationOutcome>
  setPRAutoMerge: (args: {
    prNumber: number
    enabled: boolean
    method?: GitHubPRMergeMethod
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
  updatePRState: (args: {
    prNumber: number
    state: 'open' | 'closed'
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
  markReadyForReview: (args: {
    prNumber: number
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
  markDraft: (args: {
    prNumber: number
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
  requestReviewers: (args: {
    prNumber: number
    reviewers: string[]
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
  removeReviewers: (args: {
    prNumber: number
    reviewers: string[]
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
  rerunChecks: (args: {
    prNumber: number
    headSha?: string | null
    expectedHeadSha?: string | null
    failedOnly?: boolean
    prRepo?: GitHubPrRepoSlug | null
  }) => Promise<GitHubPrMutationOutcome>
}
