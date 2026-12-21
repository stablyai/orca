import { ReviewIcon } from '@/components/github/review-status-icon'
import { getReviewIconTone } from '@/components/github/review-state-presentation'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  getWorktreeExecutionHostId,
  isUnresolvedOwnerHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WorktreeCardPrDisplay } from '../workspace-card/review/worktree-card-pr-display'
import {
  getWorktreeCardReviewCacheKeys,
  resolveWorktreeCardReview
} from '../workspace-card/review/worktree-card-review-resolution'
import {
  getReviewLabel,
  getReviewStatusLabel
} from '../workspace-card/review/worktree-review-presentation'

/** The workspace's PR as the sidebar already cached it; never fetches. */
export function useThreadReview(
  worktree: Worktree,
  repo: Repo | null
): WorktreeCardPrDisplay | null {
  const t = useTranslate()
  // Repo-owned keys never fall back to the focused host, so settings are not needed.
  const { hostedReviewCacheKey, prCacheKey } = getWorktreeCardReviewCacheKeys(
    worktree,
    repo ?? undefined,
    undefined
  )
  const hosted = useAppStoreEntry('hostedReviewCache', hostedReviewCacheKey || null)
  const cached = useAppStoreEntry('prCache', prCacheKey || null)
  const review = resolveWorktreeCardReview(worktree, hosted, cached, t).prDisplay
  if (
    !review ||
    review.provider === 'unsupported' ||
    ('isPlaceholder' in review && review.isPlaceholder)
  ) {
    return null
  }
  return review
}

export function reviewNumber(review: WorktreeCardPrDisplay): string {
  return `${getReviewLabel(review) === 'MR' ? '!' : '#'}${review.number}`
}

export function reviewSpokenLabel(review: WorktreeCardPrDisplay, t: Translate): string {
  return `${getReviewStatusLabel(review, t)} ${reviewNumber(review)}`
}

export function ThreadReviewBadge({ review }: { review: WorktreeCardPrDisplay }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 tabular-nums',
        getReviewIconTone(review, { showChecks: false })
      )}
    >
      <ReviewIcon review={review} showChecks={false} className="size-3.5" aria-hidden />
      {getReviewLabel(review) === 'MR' ? '!' : ''}
      {review.number}
    </span>
  )
}

/** Where the agent runs: this computer's label, or the remote host's. */
export function useThreadMachine(
  worktree: Worktree,
  repo: Repo | null,
  localLabel: string | null
): { label: string; local: boolean } | null {
  const t = useTranslate()
  const hostId = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  const local = hostId === LOCAL_EXECUTION_HOST_ID
  const remote = useAppStoreFieldsWhen(
    !local && !isUnresolvedOwnerHostId(hostId),
    EXECUTION_HOST_LABEL_FIELDS,
    (state) =>
      selectExecutionHostDisplayLabel(state, hostId, {
        // This copy's own transport, so an SSH target behind a paired runtime takes that runtime's name.
        sshEnvironmentId: worktree.runtimeOwnerEnvironmentId ?? null,
        t
      }),
    null
  )
  const label = local ? localLabel : remote
  return label ? { label, local } : null
}
