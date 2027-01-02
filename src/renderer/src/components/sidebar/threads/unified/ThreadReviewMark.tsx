import { useMemo } from 'react'
import type { Worktree } from '#shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import { ReviewIcon } from '@/components/github/review-status-icon'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  getWorktreeCardReviewCacheKeys,
  resolveWorktreeCardReview
} from '../../workspace-card/review/worktree-card-review-resolution'
import { getReviewStatusLabel } from '../../workspace-card/review/worktree-review-presentation'

/** The pull request of a thread's workspace; the empty mark still asks for its first load. */
export function ThreadReviewMark({
  worktree,
  repo
}: {
  worktree: Worktree
  repo: Repo
}): React.JSX.Element {
  const t = useTranslate()
  const keys = useMemo(() => getWorktreeCardReviewCacheKeys(worktree, repo, null), [repo, worktree])
  const hostedReview = useAppStoreEntry('hostedReviewCache', keys.hostedReviewCacheKey)
  const pr = useAppStoreEntry('prCache', keys.prCacheKey)
  const { prDisplay } = resolveWorktreeCardReview(worktree, hostedReview, pr, t)
  const label = prDisplay ? getReviewStatusLabel(prDisplay, t) : undefined
  const prefix = prDisplay?.provider === 'gitlab' ? '!' : '#'
  return (
    <span
      aria-hidden={!prDisplay || undefined}
      data-review-worktree={worktree.id}
      // Kept without a review, for its first load; it must not leave a gap.
      className="flex h-5 shrink-0 items-center gap-1 empty:-ml-1.5 text-muted-foreground"
      title={label}
    >
      {prDisplay ? (
        <>
          <ReviewIcon review={prDisplay} className="size-3.5" aria-hidden />
          <span aria-hidden className="text-[11px] leading-none tabular-nums">
            {prefix}
            {prDisplay.number}
          </span>
          <span className="sr-only">{label}</span>
        </>
      ) : null}
    </span>
  )
}
