import { useAutomaticTrackerReads } from '@/store/github/refresh/use-automatic-tracker-reads'
import '@/store/slices/linear/linear-issue-read'
import { consumeLinearIssueRead } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { useEffect, useMemo } from 'react'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  getPRAutoRefreshCadenceForHost,
  scaleReviewRefreshInterval,
  subscribePRAutoRefreshCadence
} from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'
import {
  getGitHubIssueUrlRepository,
  getWorktreeGitHubIssueUrl
} from '../../../../../../shared/worktree/github-issue-repository'

import { isMacAppDataPath } from '@/app-shell/platform/passive-macos-app-data-access'
import { isWindowVisible } from '@/lib/window-activity/window-visibility-interval'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { isWebClient, type WorktreeCardProps } from './worktree-card-model'
import type { useWorktreeCardFoundation } from './use-worktree-card-foundation'
import type { useWorktreeCardReviewDetails } from '../details/use-worktree-card-review-details'
import { isBridgeReviewRepo } from '@/store/slices/hosted-review/refresh/bridge-review-blur-pause'

type Foundation = ReturnType<typeof useWorktreeCardFoundation>
type ReviewDetails = ReturnType<typeof useWorktreeCardReviewDetails>

export function useWorktreeCardLifecycleEffects({
  worktree,
  repo,
  isFolder,
  hostedReviewCacheKey,
  cachedBranchFallbackGitHubPRNumber,
  linkedGitLabMR,
  linkedBitbucketPR,
  linkedAzureDevOpsPR,
  linkedGiteaPR,
  branch,
  fetchHostedReviewForBranch,
  shouldRefreshHostedReview,
  newCardStyle,
  hoverDetailsOpen,
  showIssue,
  issueCacheKey,
  fetchIssue,
  showLinearIssue,
  linearSourceContext,
  linearWorkspaceId,
  fetchLinearIssue
}: Pick<WorktreeCardProps, 'worktree' | 'repo'> &
  Pick<
    ReviewDetails,
    | 'isFolder'
    | 'hostedReviewCacheKey'
    | 'cachedBranchFallbackGitHubPRNumber'
    | 'linkedGitLabMR'
    | 'linkedBitbucketPR'
    | 'linkedAzureDevOpsPR'
    | 'linkedGiteaPR'
    | 'branch'
    | 'issueCacheKey'
    | 'linearSourceContext'
    | 'linearWorkspaceId'
  > &
  Pick<
    Foundation,
    'fetchHostedReviewForBranch' | 'newCardStyle' | 'fetchIssue' | 'fetchLinearIssue'
  > & {
    shouldRefreshHostedReview: boolean
    hoverDetailsOpen: boolean
    showIssue: boolean
    showLinearIssue: boolean
  }): void {
  const trackerReadsAllowed = useAutomaticTrackerReads(repo ? getRepoExecutionHostId(repo) : null)
  const { linkedIssue } = worktree
  // Keyed on the URL string so worktree refreshes don't restart the issue poll.
  const issueUrl = getWorktreeGitHubIssueUrl(worktree)
  const issueRepository = useMemo(
    () => (linkedIssue ? getGitHubIssueUrlRepository(issueUrl, linkedIssue) : undefined),
    [issueUrl, linkedIssue]
  )
  const hostedReviewExactKey = !branch || branch === 'HEAD' ? hostedReviewCacheKey : undefined
  useEffect(() => {
    if (
      !trackerReadsAllowed ||
      !newCardStyle ||
      !hoverDetailsOpen ||
      !isWindowVisible() ||
      shouldRefreshHostedReview ||
      isWebClient() ||
      !repo ||
      isFolder ||
      worktree.isBare ||
      !hostedReviewCacheKey ||
      isMacAppDataPath(repo.path)
    ) {
      return
    }
    // Why: hidden card metadata is revealed on whole-card hover, so fetch lazily instead of always-on polling.
    void fetchHostedReviewForBranch(repo.path, branch, {
      repoId: repo.id,
      repoOwnerExecutionHostId: getRepoExecutionHostId(repo),
      ...(hostedReviewExactKey ? { exactReviewKey: hostedReviewExactKey } : {}),
      linkedGitHubPR: worktree.linkedPR ?? null,
      ...(cachedBranchFallbackGitHubPRNumber !== null
        ? { fallbackGitHubPR: cachedBranchFallbackGitHubPRNumber }
        : {}),
      currentHeadOid: hostedReviewExactKey ? null : (worktree.head ?? null),
      linkedGitLabMR,
      linkedBitbucketPR,
      linkedAzureDevOpsPR,
      linkedGiteaPR,
      staleWhileRevalidate: true
    })
  }, [
    trackerReadsAllowed,
    hoverDetailsOpen,
    newCardStyle,
    shouldRefreshHostedReview,
    repo,
    isFolder,
    worktree.isBare,
    worktree.linkedPR,
    worktree.head,
    cachedBranchFallbackGitHubPRNumber,
    linkedGitLabMR,
    linkedBitbucketPR,
    linkedAzureDevOpsPR,
    linkedGiteaPR,
    fetchHostedReviewForBranch,
    branch,
    hostedReviewCacheKey,
    hostedReviewExactKey
  ])

  // Poll issues only while visible; hidden metadata does not justify GitHub calls.
  // Why web clients and folders too: this card is the only owner of its issue's freshness; nothing sweeps the catalog.
  useEffect(() => {
    if (!trackerReadsAllowed || !repo || !worktree.linkedIssue || !issueCacheKey || !showIssue) {
      return
    }

    const issueNumber = worktree.linkedIssue
    const parsedHost = parseExecutionHostId(getRepoExecutionHostId(repo))
    // Match review-refresh-policy host keys: null for this process (local + SSH), bare environmentId for paired hosts.
    const cadenceHost = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
    const baseIntervalMs = 5 * 60_000
    const poller = installWindowVisibilityTimeoutPoller({
      run: () =>
        fetchIssue(repo.path, issueNumber, {
          repoId: repo.id,
          ownerRepo: issueRepository,
          background: true
        }).then(() => undefined),
      getDelayMs: () =>
        scaleReviewRefreshInterval(baseIntervalMs, getPRAutoRefreshCadenceForHost(cadenceHost)),
      refreshOnFocusWhileStopped: () => true,
      pauseWhileBlurred: () => isBridgeReviewRepo(repo),
      cooldownMs: baseIntervalMs
    })
    const unsubscribeCadence = subscribePRAutoRefreshCadence((hostKey) => {
      if (hostKey === cadenceHost) {
        poller.replan()
      }
    })
    return () => {
      unsubscribeCadence()
      poller()
    }
  }, [
    repo,
    worktree.linkedIssue,
    issueRepository,
    fetchIssue,
    issueCacheKey,
    showIssue,
    trackerReadsAllowed
  ])

  useEffect(() => {
    if (
      !trackerReadsAllowed ||
      !newCardStyle ||
      !hoverDetailsOpen ||
      showIssue ||
      !repo ||
      !worktree.linkedIssue ||
      !issueCacheKey
    ) {
      return
    }
    void fetchIssue(repo.path, worktree.linkedIssue, {
      repoId: repo.id,
      ownerRepo: issueRepository,
      background: true
    })
  }, [
    newCardStyle,
    trackerReadsAllowed,
    hoverDetailsOpen,
    showIssue,
    repo,
    worktree.linkedIssue,
    issueRepository,
    fetchIssue,
    issueCacheKey
  ])

  useEffect(() => {
    if (!trackerReadsAllowed || !worktree.linkedLinearIssue || !showLinearIssue) {
      return
    }
    const controller = new AbortController()
    void consumeLinearIssueRead(
      fetchLinearIssue(worktree.linkedLinearIssue, linearWorkspaceId, {
        sourceContext: linearSourceContext
      }),
      () => !controller.signal.aborted,
      undefined,
      controller.signal
    ).catch(() => {})
    return () => controller.abort()
  }, [
    trackerReadsAllowed,
    worktree.linkedLinearIssue,
    fetchLinearIssue,
    showLinearIssue,
    linearSourceContext,
    linearWorkspaceId
  ])

  useEffect(() => {
    if (
      !trackerReadsAllowed ||
      !newCardStyle ||
      !hoverDetailsOpen ||
      showLinearIssue ||
      !worktree.linkedLinearIssue
    ) {
      return
    }
    const controller = new AbortController()
    void consumeLinearIssueRead(
      fetchLinearIssue(worktree.linkedLinearIssue, linearWorkspaceId, {
        sourceContext: linearSourceContext
      }),
      () => !controller.signal.aborted,
      undefined,
      controller.signal
    ).catch(() => {})
    return () => controller.abort()
  }, [
    newCardStyle,
    trackerReadsAllowed,
    hoverDetailsOpen,
    showLinearIssue,
    worktree.linkedLinearIssue,
    linearSourceContext,
    linearWorkspaceId,
    fetchLinearIssue
  ])
}
