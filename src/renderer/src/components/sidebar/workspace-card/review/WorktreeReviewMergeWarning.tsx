import { ArrowDownCircle, TriangleAlert } from 'lucide-react'
import { resolveGitLabMRMergeState } from '#shared/gitlab/gitlab-mr-merge-state'
import { getWorkspaceAttachmentKey } from '#shared/workspace-attachments/workspace-attachment-normalization'
import type { WorkspaceAttachment } from '#shared/worktree/types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { WorkspaceReferenceDetailsMap } from '@/lib/workspace/references/workspace-reference-details'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'

type Warning = 'github-conflicts' | 'gitlab-conflicts' | 'behind'

function mergeWarning(review?: WorktreeCardPrDisplay | null): Warning | null {
  if (review?.state !== 'open' || !('mergeable' in review)) {
    return null
  }
  if (review.provider === 'gitlab') {
    const { kind } = resolveGitLabMRMergeState(review)
    return kind === 'conflicts' ? 'gitlab-conflicts' : kind === 'behind' ? kind : null
  }
  if (review.provider !== 'github') {
    return null
  }
  // A review decision or merge queue can take precedence in the merge action. The
  // sidebar still needs to show a known conflict independently of that action.
  if (review.mergeable === 'CONFLICTING' || review.mergeStateStatus === 'DIRTY') {
    return 'github-conflicts'
  }
  return review.mergeStateStatus === 'BEHIND' ? 'behind' : null
}

function stackWarning(
  items: readonly WorkspaceAttachment[],
  details?: WorkspaceReferenceDetailsMap
): Warning | null {
  let warning: Warning | null = null
  for (const item of items) {
    const next = mergeWarning(details?.[getWorkspaceAttachmentKey(item)]?.review)
    if (next && next !== 'behind') {
      return next
    }
    warning ??= next
  }
  return warning
}

export function WorktreeReviewMergeWarning({
  review,
  items,
  details,
  showLabel,
  className
}: {
  review?: WorktreeCardPrDisplay | null
  items?: readonly WorkspaceAttachment[]
  details?: WorkspaceReferenceDetailsMap
  showLabel?: boolean
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const warning = items?.length ? stackWarning(items, details) : mergeWarning(review)
  if (!warning) {
    return null
  }
  const behind = warning === 'behind'
  const Icon = behind ? ArrowDownCircle : TriangleAlert
  const tooltip = behind
    ? t('auto.components.github.pr.merge.state.c614e2660a', 'Update the branch before merging')
    : warning === 'gitlab-conflicts'
      ? t(
          'auto.components.right.sidebar.gitlab.mr.merge.state.22b7e50621',
          'GitLab reports merge conflicts'
        )
      : t('auto.components.github.pr.merge.state.b37d45bca9', 'GitHub reports merge conflicts')
  const label = behind
    ? t('auto.components.github.pr.merge.state.039c072f94', 'Behind')
    : t('auto.components.github.pr.merge.state.7e8bbe3cd7', 'Conflicts')
  return (
    <span
      role="img"
      aria-label={`${label} · ${tooltip}`}
      title={tooltip}
      className={cn(
        'inline-flex min-w-0 items-center gap-0.5',
        showLabel && 'max-w-24 shrink-0',
        behind ? 'text-status-warning-text' : 'text-destructive',
        className
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      {showLabel ? <span className="truncate">{label}</span> : null}
    </span>
  )
}
