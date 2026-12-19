import { useTranslate } from '@/i18n/use-translate'
import { keyedHostedReviewerVotes } from '../../../../../../shared/source-control/hosted-review/hosted-reviewer-vote-keys'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'

export function WorktreeCardReviewTarget({ branch }: { branch: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="pl-5 text-2xs text-muted-foreground">
      {t('workspace.links.reviewTarget', 'Target: {{branch}}', { branch })}
    </div>
  )
}

export function WorktreeCardBitbucketReviewerDecisions({
  review
}: {
  review: WorktreeCardPrDisplay | null
}): React.JSX.Element {
  const t = useTranslate()
  const votes = review && 'reviewerVotes' in review ? review.reviewerVotes : undefined
  return (
    <div className="space-y-1 pl-5 text-2xs text-muted-foreground">
      {votes ? (
        votes.length ? (
          keyedHostedReviewerVotes(votes).map(({ vote, key }) => (
            <div key={key} className="break-words">
              {vote.name}:{' '}
              {vote.decision === 'approved'
                ? t('workspace.links.voteApproved', 'Approved')
                : vote.decision === 'changes_requested'
                  ? t('workspace.links.voteChangesRequested', 'Changes requested')
                  : vote.decision === 'pending'
                    ? t('workspace.links.votePending', 'Awaiting review')
                    : t('workspace.links.voteUnknown', 'Decision unavailable')}
            </div>
          ))
        ) : (
          <div>{t('workspace.links.noReviewerVotes', 'No reviewer decisions')}</div>
        )
      ) : (
        <div>{t('workspace.links.reviewerVotesUnavailable', 'Review information unavailable')}</div>
      )}
    </div>
  )
}
