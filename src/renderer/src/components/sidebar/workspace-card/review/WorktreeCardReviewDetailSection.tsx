import type { MouseEvent } from 'react'
import { GitPullRequest } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from '../details/WorktreeCardDetailSection'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { getProviderName, getReviewLabel } from './worktree-review-presentation'
import { WorktreeCardReferenceItem, WorktreeCardReferenceRow } from './WorktreeCardReferenceRow'
import { WorktreeCardReviewActions } from './WorktreeCardReviewActions'
import { getWorkspaceAttachmentSourceLabel } from './workspace-attachment-source-label'

export function WorktreeCardReviewDetailSection({
  review,
  reviewLabels,
  stale,
  reviewMenuOpen,
  onReviewMenuOpenChange,
  onOpenReviewInOrca,
  onUnlinkReview,
  closeHover,
  onOpenLink,
  onManageLinks
}: {
  review: WorktreeCardPrDisplay | null
  reviewLabels?: React.ReactNode
  /** The review's state is the last known one. */
  stale?: boolean
  reviewMenuOpen: boolean
  onReviewMenuOpenChange: (open: boolean) => void
  onOpenReviewInOrca?: (event: MouseEvent) => void
  onUnlinkReview?: () => void
  closeHover: () => void
  onOpenLink: (url: string, event: MouseEvent) => void
  onManageLinks?: (event: MouseEvent) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!review) {
    return null
  }
  const label = getReviewLabel(review)
  const source =
    review.provider === 'unsupported'
      ? null
      : getWorkspaceAttachmentSourceLabel({
          provider: review.provider,
          type: label === 'MR' ? 'mr' : 'pr',
          number: review.number,
          url: review.url
        })
  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<GitPullRequest className="size-3" />}
        label={t('workspace.links.reviews', 'Reviews')}
        count={1}
        onAddReference={onManageLinks}
      />
      <WorktreeCardDetailSectionContent>
        <WorktreeCardReferenceItem>
          <WorktreeCardReferenceRow
            review={review}
            reviewLabels={reviewLabels}
            kind={label === 'MR' ? 'mr' : 'pr'}
            title={review.title}
            label={`${label} ${label === 'MR' ? '!' : '#'}${review.number}`}
            provider={getProviderName(review)}
            source={source}
            stale={stale}
            url={review.url}
            onOpen={onOpenLink}
            actions={
              <WorktreeCardReviewActions
                label={label}
                number={review.number}
                provider={getProviderName(review)}
                open={reviewMenuOpen}
                onOpenChange={onReviewMenuOpenChange}
                onOpenInOrca={
                  review.url && review.provider === 'github' ? onOpenReviewInOrca : undefined
                }
                onUnlink={onUnlinkReview}
                closeHover={closeHover}
              />
            }
          />
        </WorktreeCardReferenceItem>
      </WorktreeCardDetailSectionContent>
    </WorktreeCardDetailSection>
  )
}
