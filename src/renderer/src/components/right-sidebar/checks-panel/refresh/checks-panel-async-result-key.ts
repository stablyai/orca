import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../../../shared/github/repositories/repository-identity-key'

function normalizedPRRepoIdentity(prRepo?: GitHubOwnerRepo | null): string {
  return prRepo ? githubRepoIdentityKey(prRepo) : 'none'
}

export function checksPanelAsyncResultKey(
  repoId: string,
  branch: string,
  prNumber: number | null,
  prRepo?: GitHubOwnerRepo | null,
  headSha?: string | null
): string {
  return `${repoId}::${branch}::${normalizedPRRepoIdentity(prRepo)}::${prNumber ?? 'none'}::${
    headSha ?? 'none'
  }`
}

export function checksPanelHostedReviewAsyncResultKey(
  repoId: string,
  branch: string,
  provider: string,
  reviewNumber: number | null,
  headSha?: string | null
): string {
  return `${repoId}::${branch}::${provider}::${reviewNumber ?? 'none'}::${headSha ?? 'none'}`
}

export function shouldCommitChecksPanelAsyncResult(
  currentKey: string,
  requestKey: string
): boolean {
  return currentKey === requestKey
}

/** Issue order of the panel's GitHub checks reads, and the newest forced read whose success applied. */
export type ChecksReadOrder = { issued: number; confirmed: number }

/** Stamps a GitHub checks read just before it is issued. The store orders successes but not failures, so a failure
 * that settles after a newer forced read succeeded is stale: it must not flag those fresher checks as out of date. */
export function issueChecksRead(order: { current: ChecksReadOrder }, forced: boolean) {
  const seq = ++order.current.issued
  return {
    /** Call where this read's success is applied; only a forced read proves the checks fresh as of its issue. */
    confirm: (): void => {
      if (forced) {
        order.current.confirmed = Math.max(order.current.confirmed, seq)
      }
    },
    /** Check in the same synchronous block as the failure write. */
    isStale: (): boolean => seq <= order.current.confirmed
  }
}

/** A changed review retires every read issued so far, so none of their late failures can apply to it. */
export function retireChecksReads(order: { current: ChecksReadOrder }): void {
  order.current.confirmed = order.current.issued
}
