import { notifyWorkItemDetailsMutation } from '@/components/github/github-work-item-comment-mutations'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { readHostedReviewProperties } from '@/runtime/source-control/reviews/hosted-review-properties-client'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type {
  HostedReviewPropertiesParams,
  HostedReviewPropertiesResult,
  HostedReviewReviewer
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { PropertyChanges, PropertyRules } from './pull-request-property-edits'
import { callSidebarGitHub } from './use-pull-request-sidebar-details'

type Target = HostedReviewPropertiesParams['target']
type ReviewerChanges = PropertyChanges<HostedReviewReviewer>

/** A person and a team can share a name, so the key says which. */
export function reviewerKey(reviewer: HostedReviewReviewer): string {
  return reviewer.kind === 'team'
    ? `team:${reviewer.combinedSlug.toLowerCase()}`
    : `user:${reviewer.login.toLowerCase()}`
}

export const reviewerRules: PropertyRules<HostedReviewReviewer> = {
  keyOf: reviewerKey,
  isOn: (reviewer) => reviewer.requested,
  turn: (reviewer, on) => {
    if (reviewer.kind === 'team') {
      return on ? reviewer : null
    }
    // GitHub, which sends no id, keeps a review once its request goes. GitLab drops the reviewer.
    const stays = on || (reviewer.id === undefined && reviewer.state !== null)
    return stays ? { ...reviewer, requested: on } : null
  },
  inUse: new Map()
}

/** The whole reviewer set to write, since GitLab has no add or remove. */
export function nextGitLabReviewerIds(
  { reviewers, allowsMultipleReviewers }: HostedReviewPropertiesResult,
  { add, remove }: ReviewerChanges
): number[] {
  const idsOf = (list: readonly HostedReviewReviewer[]): number[] =>
    list.map((reviewer) => {
      if (reviewer.kind !== 'user' || reviewer.id === undefined) {
        throw new Error('A GitLab reviewer has no id.')
      }
      return reviewer.id
    })
  if (!reviewers) {
    // Writing from a partial list would drop the reviewers it left out.
    throw new Error("GitLab didn't return the full reviewer list.")
  }
  const removed = new Set(idsOf(remove))
  const kept = add.length > 0 && !allowsMultipleReviewers ? [] : idsOf(reviewers)
  return [...new Set([...kept.filter((id) => !removed.has(id)), ...idsOf(add)])]
}

/** Saves one batch on the repository's own host; throws the provider's reason when refused. */
export async function updateHostedReviewReviewers(
  repo: Repo,
  target: Target,
  changes: ReviewerChanges
): Promise<void> {
  const repoOwnerExecutionHostId = getRepoExecutionHostId(repo)
  if (target.provider === 'gitlab') {
    const current = await readHostedReviewProperties(repo, target)
    const result = await gitLabApiFor({
      repoPath: repo.path,
      repoOwnerExecutionHostId
    }).updateMRReviewers({
      repoPath: repo.path,
      repoId: repo.id,
      iid: target.number,
      projectRef: target.projectRef,
      reviewerIds: nextGitLabReviewerIds(current, changes)
    })
    if (!result.ok) {
      throw new Error(codeHostErrorText(result))
    }
    return
  }
  const { number, prRepo } = target
  try {
    for (const [method, people] of [
      ['requestPRReviewers', changes.add],
      ['removePRReviewers', changes.remove]
    ] as const) {
      if (people.length === 0) {
        continue
      }
      const reviewers = people.map((who) => (who.kind === 'team' ? who.combinedSlug : who.login))
      const result = await callSidebarGitHub(
        repo,
        `github.${method}`,
        { prNumber: number, prRepo, reviewers },
        window.api.gh[method],
        { ownerRepo: prRepo }
      )
      if (!result.ok) {
        throw new Error(codeHostErrorText(result))
      }
    }
  } finally {
    // The first of two writes can land before the second fails.
    notifyWorkItemDetailsMutation(
      { repoPath: repo.path, repoId: repo.id, type: 'pr', number },
      { local: parseRoutableExecutionHostId(repoOwnerExecutionHostId)?.kind !== 'runtime' }
    )
  }
}
