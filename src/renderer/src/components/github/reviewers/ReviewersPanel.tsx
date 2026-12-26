import React from 'react'
import { useIsolatedStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'
import { getGitHubPRReviewerRows } from '../../../../../shared/github/pull-requests/pr-reviewer-display'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { ReviewersPanelPicker } from './ReviewersPanelPicker'
import { ReviewersRequestedList } from './ReviewersRequestedList'
import type { ReviewersPanelSurface } from './reviewers-panel-surface'
import { useReviewersPanel, type ReviewersPanelInput } from './use-reviewers-panel'

export type ReviewersPanelProps = ReviewersPanelInput & { loading: boolean }

export function ReviewersPanel({
  loading,
  ...input
}: ReviewersPanelProps & {
  ownerTarget: RuntimeClientTarget
  surface: ReviewersPanelSurface
}): React.JSX.Element {
  const t = useTranslate()
  const copy = input.surface.copy(t)
  const { announce, statusRegion } = useIsolatedStatusAnnouncement()
  const { inputRef, ...panel } = useReviewersPanel({ ...input, announce })
  return (
    <section>
      {statusRegion}
      <div className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        <span>{copy.title}</span>
        <ReviewersPanelPicker
          panel={panel}
          inputRef={inputRef}
          surface={input.surface}
          copy={copy}
        />
      </div>
      <ReviewersRequestedList
        reviewers={getGitHubPRReviewerRows({
          ...input.item,
          reviewRequests: panel.localReviewRequests
        })}
        loading={loading && !panel.hasReviewerMetadata}
        selectedReviewerLogins={panel.selectedReviewerLogins}
        disabled={panel.submitting || !panel.canRequestReview}
        copy={copy}
        onRemove={panel.removeReviewer}
      />
    </section>
  )
}
