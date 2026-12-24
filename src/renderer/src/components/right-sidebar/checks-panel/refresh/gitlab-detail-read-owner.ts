// One mounted Checks panel's GitLab detail read owner: the committed selection a details reply may
// paint, plus an ordering fence so only the latest admitted read can publish and only the read that
// owns the section loading flags can clear them. Panel-local, O(1) per admission and settlement.

import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'

export type GitLabDetailReadOwnerInput = {
  repoId: string | null | undefined
  repoPath: string | null | undefined
  repoExecutionHostId: string | null | undefined
  repoConnectionId: string | null | undefined
  worktreeId: string | null | undefined
  worktreeHostId: string | null | undefined
  worktreeRuntimeOwnerEnvironmentId: string | null | undefined
  copyHostId: string | null | undefined
  runtimeEnvironmentId: string | null | undefined
  localExecutionScope: string | null | undefined
  branch: string
  hostedReviewCacheKey: string
  /** The panel's selected review; null before any review is selected. */
  review: {
    provider: string
    number: number
    headSha?: string
    url?: string
    gitlabProject?: GitLabProjectRef
  } | null
}

/** Push target, focus, visibility, poll status and backoff are deliberately not part of the owner. */
export function buildGitLabDetailReadOwnerKey(input: GitLabDetailReadOwnerInput): string {
  const review = input.review
  return JSON.stringify([
    input.repoId ?? null,
    input.repoPath ?? null,
    input.repoExecutionHostId ?? null,
    input.repoConnectionId ?? null,
    input.worktreeId ?? null,
    input.worktreeHostId ?? null,
    input.worktreeRuntimeOwnerEnvironmentId ?? null,
    input.copyHostId ?? null,
    input.runtimeEnvironmentId ?? null,
    input.localExecutionScope ?? null,
    input.branch,
    input.hostedReviewCacheKey,
    // Other providers only mark that a non-GitLab review owns the panel; their numbers don't matter here.
    review === null
      ? null
      : review.provider === 'gitlab'
        ? [
            'gitlab',
            review.number,
            review.headSha ?? null,
            review.url ?? null,
            review.gitlabProject?.host ?? null,
            review.gitlabProject?.path ?? null
          ]
        : [review.provider]
  ])
}

export type GitLabDetailReadOwner = {
  /** Last committed owner key; null before the first layout commit. */
  key: string | null
  epoch: number
  live: boolean
  /** Panel-local admission counter; never reset, so tokens stay unique across epochs. */
  sequence: number
  /** Latest admitted read in this epoch. */
  latest: number | null
  /** Read that owns both section loading flags in this epoch. */
  pending: number | null
}

export type GitLabDetailReadTicket = { epoch: number; sequence: number }

export function createGitLabDetailReadOwner(): GitLabDetailReadOwner {
  return {
    key: null,
    epoch: 0,
    live: false,
    sequence: 0,
    latest: null,
    pending: null
  }
}

/**
 * Layout commit. A new owner key opens a fresh epoch, so reads admitted for the previous owner can
 * no longer publish or clear loading, even if the same key returns later. Re-running setup for the
 * same committed key on the same mounted panel (a Strict Mode effect replay) resumes that epoch.
 * Returns what the caller must clear for a replaced owner.
 */
export function commitGitLabDetailReadOwner(
  owner: GitLabDetailReadOwner,
  key: string
): { ownerChanged: boolean; clearLoading: boolean } {
  if (owner.key === key) {
    owner.live = true
    return { ownerChanged: false, clearLoading: false }
  }
  const clearLoading = owner.pending !== null
  owner.key = key
  owner.epoch += 1
  owner.live = true
  owner.latest = null
  owner.pending = null
  return { ownerChanged: true, clearLoading }
}

/** Layout cleanup (owner change, unmount, Strict Mode replay): no read may write until a commit. */
export function retireGitLabDetailReadOwner(owner: GitLabDetailReadOwner): void {
  owner.live = false
}

/**
 * Admission after the caller's own gates. A read routed from a model whose owner differs from the
 * committed owner gets no ticket: it can't claim the sequence, the loading flags, or publication.
 */
export function admitGitLabDetailRead(
  owner: GitLabDetailReadOwner,
  routedOwnerKey: string
): GitLabDetailReadTicket | null {
  if (!owner.live || owner.key !== routedOwnerKey) {
    return null
  }
  owner.sequence += 1
  owner.latest = owner.sequence
  owner.pending = owner.sequence
  return { epoch: owner.epoch, sequence: owner.sequence }
}

/** Publication fence: live epoch and the exact latest admission. Caller guards apply on top. */
export function isLatestGitLabDetailRead(
  owner: GitLabDetailReadOwner,
  ticket: GitLabDetailReadTicket
): boolean {
  return owner.live && owner.epoch === ticket.epoch && owner.latest === ticket.sequence
}

/** Settlement: true when this read still owns the loading flags and must clear them. */
export function releaseGitLabDetailReadLoading(
  owner: GitLabDetailReadOwner,
  ticket: GitLabDetailReadTicket
): boolean {
  if (!owner.live || owner.epoch !== ticket.epoch || owner.pending !== ticket.sequence) {
    return false
  }
  owner.pending = null
  return true
}

/**
 * A push-target-only panel context change keeps the GitLab detail loading flags, backoff and
 * signature only under the same GitLab read owner: a selected GitLab review, or the pre-selection
 * owner while a GitLab detail read admitted for it (a create or other override) still holds the
 * loading flags. Loading set by anything else (a GitHub Refresh with a suppressed PR) keeps its reset.
 */
export function keepsGitLabDetailStateOnPushTargetOnlyChange(input: {
  previousOwnerKey: string
  ownerKey: string
  gitLabSelected: boolean
  noReviewSelected: boolean
  /** Owner key of the GitLab detail read holding the loading flags; null when none does. */
  loadingOwnerKey: string | null
}): boolean {
  if (input.previousOwnerKey !== input.ownerKey) {
    return false
  }
  return (
    input.gitLabSelected || (input.noReviewSelected && input.loadingOwnerKey === input.ownerKey)
  )
}
