import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { isGitHubMergeabilityComputing } from '../../../../../src/shared/github/pull-requests/merge/pull-request-merge-state'
import {
  GitHubPRMergeabilityRecheck,
  withGitHubPRMergeability
} from '../../../../../src/shared/github/pull-requests/merge/pull-request-mergeability-recheck'
import type { GitHubWorkItem } from '../../../../../src/shared/github/work-items/work-item-types'
import { matchesGitHubWorkItemTarget } from '../../../../../src/shared/github/work-items/work-item-target'
import { useAppActive } from '../../../hooks/use-now'
import { useHostQuery } from '../../../query/host-query'
import type { HostQueryTarget } from '../../../query/host-query-key'
import {
  NO_SOURCE_CONTROL_SETTINGS_INPUT,
  sourceControlSettingsQuery
} from '../../settings/mobile-source-control-settings'
import type { PRAutoRefreshCadence } from '../../../../../src/shared/source-control/hosted-review/review-refresh-policy'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { githubWorkItemBySlugRead } from '../../../tasks/providers/mobile-task-source-search-operations'
import { mobileRepoSelectorFromWorktreeId } from '../creation/mobile-hosted-review-service'
import { prDetailsRepo } from './mobile-pr-queries'
import type { PrBranchReview, PrSidebarProvider } from './mobile-pr-sidebar-state'

// The host reads within its own PR refresh budget; its Auto-refresh Off makes no automatic re-reads.
const recheck = new GitHubPRMergeabilityRecheck()
const subscribeRecheck = (listener: () => void) => recheck.onChange(listener)
const selectPrAutoRefresh = (settings: { prAutoRefresh?: PRAutoRefreshCadence }) =>
  settings.prAutoRefresh ?? 'default'

/**
 * While the PR on screen reads as GitHub still computing, joins the same bounded re-read desktop
 * surfaces use and returns its answer, so the merge control and the next step both settle.
 */
export function useMobilePrMergeabilityRecheck(
  input: { hostId: string; client: RpcClient | null; worktreeId: string },
  target: HostQueryTarget,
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
  const resolved = useSyncExternalStore(subscribeRecheck, () =>
    key ? recheck.resolved(key, { headSha, baseSha, baseRefName }) : null
  )
  const hostCadence = useHostQuery(
    sourceControlSettingsQuery,
    { hostId, client },
    { exec: target.exec },
    NO_SOURCE_CONTROL_SETTINGS_INPUT,
    { enabled: key !== null, select: selectPrAutoRefresh }
  ).data
  const canRead = hostCadence !== undefined && hostCadence !== 'off'
  const live = useRef({ client, repository, number: pr?.number ?? 0, visible: false, canRead })
  useLayoutEffect(() => {
    live.current = {
      client,
      repository,
      number: pr?.number ?? 0,
      visible: shown && appActive,
      canRead
    }
  })
  useEffect(() => {
    if (shown && appActive && canRead) {
      recheck.resume()
    }
  }, [shown, appActive, canRead])
  useEffect(() => {
    if (!key) {
      return
    }
    return recheck.subscribe(
      key,
      {
        isVisible: () => live.current.visible,
        canRead: () => live.current.canRead,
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
