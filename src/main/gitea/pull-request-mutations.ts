import { resolveGiteaRepoTarget, type GiteaRepoTarget } from './requests/gitea-repo-target'
import type {
  GiteaMutationResult,
  GiteaPullRequestUpdate,
  GiteaReviewEvent
} from '../../shared/gitea/gitea-types'
import { encodedRepoPath, giteaRepoWrite } from './requests/gitea-request'
import type { GiteaRepoRef } from './repository-ref'

const NOT_A_GITEA_REPO = 'This repository is not a recognized Gitea remote.'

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
  event: GiteaReviewEvent,
  body: string
): Promise<GiteaMutationResult> {
  // Gitea rejects a change request or plain comment review without a body.
  if (event !== 'APPROVED' && !body) {
    return { ok: false, error: 'Add a comment to explain the review.' }
  }
  const repo = await resolveGiteaRepoTarget(target)
  if (!repo) {
    return { ok: false, error: NOT_A_GITEA_REPO }
  }
  const result = await giteaRepoWrite<unknown>(repo, `${pullPath(repo, prNumber)}/reviews`, {
    method: 'POST',
    body: { event, body }
  })
  return result.ok ? { ok: true } : { ok: false, error: result.error }
}
