import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { isGitHubMergeabilityComputing } from '../../../../../src/shared/github/pull-requests/merge/pull-request-merge-state'
import {
  GitHubPRMergeabilityRecheck,
  withGitHubPRMergeability
} from '../../../../../src/shared/github/pull-requests/merge/pull-request-mergeability-recheck'
import type { GitHubWorkItem } from '../../../../../src/shared/github/work-items/work-item-types'
import { matchesGitHubWorkItemTarget } from '../../../../../src/shared/github/work-items/work-item-target'
import { useAppActive } from '../../../hooks/use-now'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { githubWorkItemBySlugRead } from '../../../tasks/providers/mobile-task-source-search-operations'
import { mobileRepoSelectorFromWorktreeId } from '../creation/mobile-hosted-review-service'
import { prDetailsRepo } from './mobile-pr-queries'
import type { PrBranchReview, PrSidebarProvider } from './mobile-pr-sidebar-state'

// The host reads within its own PR refresh budget and returns nothing while its Auto-refresh is Off.
const recheck = new GitHubPRMergeabilityRecheck()

/**
 * While the PR on screen reads as GitHub still computing, joins the same bounded re-read desktop
 * surfaces use and returns its answer, so the merge control and the next step both settle.
 */
export function useMobilePrMergeabilityRecheck(
  input: { hostId: string; client: RpcClient | null; worktreeId: string },
  review: PrBranchReview | undefined,
  provider: PrSidebarProvider,
  shown: boolean
): PrBranchReview | undefined {
  const { hostId, client, worktreeId } = input
  const pr = provider === 'github' && review?.kind === 'found' ? review.pr : null
  const appActive = useAppActive()
  const repository = pr ? prDetailsRepo(pr) : null
  const key =
    pr && client && repository && isGitHubMergeabilityComputing(pr)
      ? `${hostId}\u0000${pr.url.trim().toLowerCase()}`
      : null
  const headSha = pr?.headSha
  const baseSha = pr?.baseSha
  const baseRefName = pr?.baseRefName
  const resolved = useSyncExternalStore(
    (listener) => recheck.onChange(listener),
    () => (key ? recheck.resolved(key, { headSha, baseSha, baseRefName }) : null)
  )
  const live = useRef({ client, repository, number: pr?.number ?? 0, visible: false })
  useLayoutEffect(() => {
    live.current = { client, repository, number: pr?.number ?? 0, visible: shown && appActive }
  })
  useEffect(() => {
    if (shown && appActive) {
      recheck.resume()
    }
  }, [shown, appActive])
  useEffect(() => {
    if (!key) {
      return
    }
    return recheck.subscribe(
      key,
      {
        isVisible: () => live.current.visible,
        read: async () => {
          const { client: current, repository: repo, number } = live.current
          if (!current || !repo) {
            return null
          }
          const reply = await githubWorkItemBySlugRead.request(current, {
            repo: mobileRepoSelectorFromWorktreeId(worktreeId),
            owner: repo.owner,
            ownerRepo: repo.repo,
            ...(repo.host ? { host: repo.host } : {}),
            number,
            type: 'pr',
            preview: true,
            budgeted: true
          })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup parser keeps provider fields; the target is checked before use.
          const item = githubWorkItemBySlugRead.interpret(reply) as GitHubWorkItem | null
          if (
            !item ||
            !matchesGitHubWorkItemTarget(item, { repository: repo, type: 'pr', number })
          ) {
            return null
          }
          return {
            mergeable: item.mergeable,
            mergeStateStatus: item.mergeStateStatus,
            ...(item.headSha ? { headSha: item.headSha } : {}),
            ...(item.baseRefName ? { baseRefName: item.baseRefName } : {})
          }
        }
      },
      { headSha, baseSha, baseRefName }
    )
  }, [key, headSha, baseSha, baseRefName, worktreeId])
  return useMemo(
    () =>
      resolved && pr && review?.kind === 'found'
        ? { ...review, pr: withGitHubPRMergeability(review.pr, resolved) }
        : review,
    [pr, resolved, review]
  )
}
