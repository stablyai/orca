import {
  buildFixBrokenChecksPrompt,
  getBrokenChecks,
  getCheckDetailsPromptKey
} from '../../../../../../shared/source-control/checks/pr-checks-fix-prompt'
import { hostedReviewInfoFromGitHubPRInfo as gitHubPRToChecksPanelReview } from '../../../../../../shared/source-control/hosted-review/hosted-review-github'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { useAppStore } from '@/store/index'
import { getGitHubPRCacheKey } from '../../../../../../shared/github/cache/github-cache-key'
import { getHostedReviewCacheKey } from '@/store/slices/hosted-review/hosted-review-cache-identity'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { findCheckRunDetailsOwner } from '@/store/slices/editor/checks/check-run-details-owner'
import { repoOwnsWorktreeHost } from '@/store/repos/repo-host-identity'
import type { Worktree } from '#shared/worktree/types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type {
  PRCheckDetail,
  PRCheckRunDetails
} from '../../../../../../shared/github/checks/check-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isGitHubPRSuppressed } from '../../../../../../shared/worktree/hosted-review/github-pr-suppression'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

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

/** The workspace and project the fix runs for. Ids repeat across hosts, so twins follow the tab's owner. */
export function resolveCheckRunDetailsFixTarget(
  worktreeId: string,
  tabId?: string
): { worktree: Worktree; repo: Repo | null } | null {
  const store = useAppStore.getState()
  const rows = getIndexedWorktreesById(selectWorktreesByRepo(store), worktreeId)
  const repos = store.repos.filter((repo) => repo.id === rows[0]?.repoId)
  if (rows.length < 2 && repos.length < 2) {
    return rows[0] ? { worktree: rows[0], repo: repos[0] ?? null } : null
  }
  const file = store.openFiles.find(
    (entry) => entry.id === tabId && entry.worktreeId === worktreeId
  )
  const owner = file ? findCheckRunDetailsOwner(store, file) : null
  const worktree = owner && rows.find((row) => repoOwnsWorktreeHost(owner.repo, row))
  return worktree ? { worktree, repo: owner.repo } : null
}

export function resolveHostedReviewForCheckRunDetailsFix(
  worktreeId: string,
  tabId?: string
): HostedReviewInfo | null {
  const store = useAppStore.getState()
  const target = resolveCheckRunDetailsFixTarget(worktreeId, tabId)
  if (!target?.repo) {
    return null
  }
  const { worktree, repo } = target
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

export function buildCheckRunDetailsFixBasePrompt(args: {
  worktreeId: string
  check: PRCheckDetail
  details: PRCheckRunDetails | null
  tabId?: string
}): string | null {
  const review = resolveHostedReviewForCheckRunDetailsFix(args.worktreeId, args.tabId)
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
  tabId?: string
): string | undefined {
  if (!worktreeId) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.1a8c4e2b90',
      'Select a workspace before launching an AI action.'
    )
  }
  const target = resolveCheckRunDetailsFixTarget(worktreeId, tabId)
  if (!target) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.1a8c4e2b90',
      'Select a workspace before launching an AI action.'
    )
  }
  if (!target.repo) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.4f2d9a8c17',
      'Select a repository before launching an AI action.'
    )
  }
  if (!resolveHostedReviewForCheckRunDetailsFix(worktreeId, tabId)) {
    return t(
      'auto.components.editor.check.run.details.fix.with.ai.7c3e1b5d42',
      'Open a PR or MR before launching an AI fix.'
    )
  }
  return undefined
}

export function resolveCheckRunDetailsFixRepo(
  worktreeId: string | null,
  tabId?: string
): Repo | null {
  return worktreeId ? (resolveCheckRunDetailsFixTarget(worktreeId, tabId)?.repo ?? null) : null
}
