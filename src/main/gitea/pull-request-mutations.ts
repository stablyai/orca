import { resolveGiteaRepoTarget, type GiteaRepoTarget } from './requests/gitea-repo-target'
import type {
  GiteaMutationResult,
  GiteaPullRequestUpdate,
  GiteaReviewEvent
} from '#shared/gitea/gitea-types'
import { encodedRepoPath, giteaRepoGet, giteaRepoWrite } from './requests/gitea-request'
import type { GiteaRepoRef } from './repository-ref'

const NOT_A_GITEA_REPO = 'This repository is not a recognized Gitea remote.'

export const GITEA_HEAD_MOVED_ERROR =
  'This pull request has new commits since you loaded it. Review them before trying again.'

function pullPath(repo: Pick<GiteaRepoRef, 'owner' | 'repo'>, prNumber: number): string {
  return `/repos/${encodedRepoPath(repo)}/pulls/${encodeURIComponent(String(prNumber))}`
}

/** Edits a PR's title or description, or closes/reopens it. */
export async function updateGiteaPullRequest(
  target: GiteaRepoTarget,
  prNumber: number,
  updates: GiteaPullRequestUpdate
): Promise<GiteaMutationResult> {
  const body = Object.fromEntries(
    Object.entries({ title: updates.title, body: updates.body, state: updates.state }).filter(
      ([, value]) => value !== undefined
    )
  )
  if (Object.keys(body).length === 0) {
    return { ok: true }
  }
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo) {
    return { ok: false, error: NOT_A_GITEA_REPO }
  }
  const result = await giteaRepoWrite<unknown>(repo, pullPath(repo, prNumber), {
    method: 'PATCH',
    body
  })
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}

/** Approves, requests changes on, or comments on a PR as one review. */
export async function submitGiteaPullRequestReview(
  target: GiteaRepoTarget,
  prNumber: number,
  review: { event: GiteaReviewEvent; body: string; headSha: string }
): Promise<GiteaMutationResult> {
  const { event, body, headSha } = review
  // Gitea rejects a change request or plain comment review without a body.
  if (event !== 'APPROVED' && !body) {
    return { ok: false, error: 'Add a comment to explain the review.' }
  }
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo) {
    return { ok: false, error: NOT_A_GITEA_REPO }
  }
  // Gitea accepts a verdict on an outdated commit and may still count it, so check the head first.
  if (event !== 'COMMENT') {
    const pull = await giteaRepoGet<{ head?: { sha?: string | null } | null }>(
      repo,
      pullPath(repo, prNumber)
    )
    const currentHead = pull?.head?.sha
    if (!currentHead) {
      return { ok: false, error: 'Could not check the latest commit of this pull request.' }
    }
    if (currentHead !== headSha) {
      return { ok: false, error: GITEA_HEAD_MOVED_ERROR }
    }
  }
  const result = await giteaRepoWrite<unknown>(repo, `${pullPath(repo, prNumber)}/reviews`, {
    method: 'POST',
    body: { event, body, commit_id: headSha }
  })
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
