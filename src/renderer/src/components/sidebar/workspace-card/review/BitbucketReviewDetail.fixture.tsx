import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WorktreeCardReviewDetailSection } from './WorktreeCardReviewDetailSection'
import { WorktreeCardLinkedItemsSection } from './WorktreeCardLinkedItemsSection'
import { referenceReview, referenceWorkspace } from './workspace-reference-fixtures.test-support'

function reviewDetails(single: boolean) {
  return defineFixture({
    width: 360,
    render: () => (
      <div className="space-y-4 bg-popover p-3 text-popover-foreground">
        {[
          {
            label: 'Named decisions',
            votes: [
              { name: 'Alex Chen', decision: 'approved' as const },
              { name: 'Sam Rivera', decision: 'changes_requested' as const }
            ]
          },
          { label: 'Empty decisions', votes: [] },
          { label: 'Unavailable decisions', votes: undefined }
        ].map(({ label, votes }, index) => {
          const review = referenceReview(index + 1, {
            provider: 'bitbucket',
            title: 'Improve workspace navigation',
            url: `https://bitbucket.org/example/demo/pull-requests/${index + 1}`,
            baseRefName: 'release/navigation',
            reviewerVotes: votes
          })
          return (
            <div key={label} className="space-y-1">
              <div className="text-xs text-muted-foreground">{label}</div>
              {single ? (
                <WorktreeCardReviewDetailSection
                  review={review}
                  reviewMenuOpen={false}
                  onReviewMenuOpenChange={() => {}}
                  closeHover={() => {}}
                  onOpenLink={() => {}}
                />
              ) : (
                <WorktreeCardLinkedItemsSection
                  workspace={{
                    ...referenceWorkspace,
                    linkedPR: null,
                    linkedBitbucketPR: index + 1
                  }}
                  review={review}
                  showItems
                  filter="reviews"
                />
              )}
            </div>
          )
        })}
      </div>
    )
  })
}

export const single = reviewDetails(true)
export const linked = reviewDetails(false)

export const github = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-popover p-3 text-popover-foreground">
      <WorktreeCardReviewDetailSection
        review={referenceReview(7, {
          baseRefName: 'main',
          reviewerVotes: [{ name: 'Alex Chen', decision: 'approved' }]
        })}
        reviewMenuOpen={false}
        onReviewMenuOpenChange={() => {}}
        closeHover={() => {}}
        onOpenLink={() => {}}
      />
    </div>
  )
})
