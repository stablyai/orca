import {
  buildFixBrokenChecksPrompt,
  getBrokenChecks,
  getCheckDetailsPromptKey
} from '#shared/source-control/checks/pr-checks-fix-prompt'
import { hostedReviewInfoFromGitHubPRInfo as gitHubPRToChecksPanelReview } from '#shared/source-control/hosted-review/hosted-review-github'
import { getWorktreeGitIdentityDisplay } from '#shared/worktree/row-display/git-identity-display'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getGitHubPRCacheKey } from '#shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import type { Repo } from '#shared/repository/repo-types'
import type { DetectedWorktree, Worktree } from '#shared/worktree/types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isGitHubPRSuppressed } from '#shared/worktree/hosted-review/github-pr-suppression'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'

export const CHECK_RUN_DETAILS_FIX_STATE_FIELDS = [
  'worktreesByRepo',
  'repos',
  'settings',
  'prCache',
  'hostedReviewCache',
  'detectedWorktreesByRepo',
  'folderWorkspaces',
  'projectGroups',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'floatingWorkspacePath',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'removedRuntimeEnvironmentIds',
  'wslMovedProjects'
] as const

type CheckRunDetailsFixState = Pick<
  AppState,
  (typeof CHECK_RUN_DETAILS_FIX_STATE_FIELDS)[number]
> & {
  getKnownWorktreeById?: AppState['getKnownWorktreeById']
}

export function resolveCheckRunDetailsFixCheck(
  check: PRCheckDetail,
  details: PRCheckRunDetails | null
): PRCheckDetail {
  if (!details) {
    return check
  }
  return {
    ...check,
    status: (details.status as PRCheckDetail['status'] | undefined) ?? check.status,
    conclusion: (details.conclusion as PRCheckDetail['conclusion'] | undefined) ?? check.conclusion
  }
}

export function isCheckRunDetailsFixCandidate(
  check: PRCheckDetail,
  details: PRCheckRunDetails | null = null
): boolean {
  return getBrokenChecks([resolveCheckRunDetailsFixCheck(check, details)]).length > 0
}

export function resolveCheckRunDetailsFixWorktree(
  worktreeId: string | null,
  store: CheckRunDetailsFixState = useAppStore.getState()
): Worktree | DetectedWorktree | null {
  if (!worktreeId) {
    return null
  }
  const hostId = getResolvedExecutionHostIdForWorktree(store, worktreeId)
  if (!hostId) {
    return null
  }
  // Field pickers omit store methods; the pure lookup reads the same subscribed fields.
  const worktree = store.getKnownWorktreeById
    ? store.getKnownWorktreeById(worktreeId, hostId)
    : findKnownWorktreeById(store, worktreeId, hostId)
  return worktree ?? null
}

export function resolveHostedReviewForCheckRunDetailsFix(
  worktreeId: string,
  store: CheckRunDetailsFixState = useAppStore.getState()
): HostedReviewInfo | null {
  const worktree = resolveCheckRunDetailsFixWorktree(worktreeId, store)
  if (!worktree) {
    return null
  }
  const repo = findRepoOfTwinSafeWorktree(store.repos, worktree) ?? null
  if (!repo) {
    return null
  }
  const identity = getWorktreeGitIdentityDisplay(worktree)
  const branch = identity?.kind === 'branch' ? identity.branchName : null
  if (!branch) {
    return null
  }
  const settings = store.settings
  const prCacheKey = getGitHubPRCacheKey(
    repo.path,
    repo.id,
    branch,
    settings,
    repo.connectionId,
    repo.executionHostId,
    true
  )
  const hostedReviewCacheKey = getHostedReviewCacheKey(
    repo.path,
    branch,
    settings,
    repo.id,
    repo.connectionId,
    repo.executionHostId,
    true
  )
  const pr = prCacheKey ? (store.prCache[prCacheKey]?.data ?? null) : null
  const hostedReview = hostedReviewCacheKey
    ? (store.hostedReviewCache[hostedReviewCacheKey]?.data ?? null)
    : null
  const gitLabHostedReview = hostedReview?.provider === 'gitlab' ? hostedReview : null
  const linkedGitLabMR = worktree.linkedGitLabMR ?? null
  if (gitLabHostedReview) {
    return gitLabHostedReview
  }
  if (linkedGitLabMR !== null) {
    return null
  }
  return pr && !isGitHubPRSuppressed(worktree, pr.number) ? gitHubPRToChecksPanelReview(pr) : null
}

export function buildCheckRunDetailsFixBasePrompt(
  args: {
    worktreeId: string
    check: PRCheckDetail
    details: PRCheckRunDetails | null
  },
  store?: CheckRunDetailsFixState
): string | null {
  const review = resolveHostedReviewForCheckRunDetailsFix(args.worktreeId, store)
  if (!review) {
    return null
  }
  const resolvedCheck = resolveCheckRunDetailsFixCheck(args.check, args.details)
  if (!isCheckRunDetailsFixCandidate(resolvedCheck)) {
    return null
  }
  const checkRunDetailsByCheckKey = args.details
    ? { [getCheckDetailsPromptKey(resolvedCheck, 0)]: args.details }
    : undefined
  return buildFixBrokenChecksPrompt({
    reviewKind: review.provider === 'gitlab' ? 'MR' : 'PR',
    reviewNumber: review.number,
    reviewTitle: review.title,
    reviewUrl: review.url,
    checks: [resolvedCheck],
    checkRunDetailsByCheckKey
  })
}

export function getCheckRunDetailsFixDisabledReason(
  worktreeId: string | null,
  t: Translate = translate,
  store: CheckRunDetailsFixState = useAppStore.getState()
): string | undefined {
  if (!worktreeId) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.1a8c4e2b90',
      'Select a workspace before launching an AI action.'
    )
  }
  const worktree = resolveCheckRunDetailsFixWorktree(worktreeId, store)
  if (!worktree) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.1a8c4e2b90',
      'Select a workspace before launching an AI action.'
    )
  }
  const repo = findRepoOfTwinSafeWorktree(store.repos, worktree) ?? null
  if (!repo) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.4f2d9a8c17',
      'Select a repository before launching an AI action.'
    )
  }
  if (!resolveHostedReviewForCheckRunDetailsFix(worktreeId, store)) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.7c3e1b5d42',
      'Open a PR or MR before launching an AI fix.'
    )
  }
  return undefined
}

export function resolveCheckRunDetailsFixRepo(
  worktreeId: string | null,
  store: CheckRunDetailsFixState = useAppStore.getState()
): Repo | null {
  if (!worktreeId) {
    return null
  }
  const worktree = resolveCheckRunDetailsFixWorktree(worktreeId, store)
  if (!worktree) {
    return null
  }
  return findRepoOfTwinSafeWorktree(store.repos, worktree) ?? null
}
