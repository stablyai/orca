import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { WorktreeCardLinkedItemsSection } from './WorktreeCardLinkedItemsSection'
import { referenceReview, referenceWorkspace } from './workspace-reference-fixtures.test-support'

export const decisions = defineFixture({
  width: 360,
  render: () => (
    <div className="space-y-4 bg-popover p-3 text-popover-foreground">
      {[
        {
          label: 'Mixed reviewer decisions',
          votes: [
            { name: 'Alex Chen', decision: 'approved' as const },
            { name: 'Sam Rivera', decision: 'changes_requested' as const },
            { name: 'Taylor Lee', decision: 'pending' as const }
          ]
        },
        {
          label: 'Duplicate and anonymous reviewers',
          votes: [
            { id: 'account:alex-1', name: 'Alex Chen', decision: 'approved' as const },
            { id: 'account:alex-2', name: 'Alex Chen', decision: 'approved' as const },
            { name: 'Reviewer', decision: 'pending' as const },
            { name: 'Reviewer', decision: 'pending' as const }
          ]
        },
        { label: 'Review information unavailable', votes: undefined },
        { label: 'No reviewer decisions', votes: [] }
      ].map(({ label, votes }, index) => (
        <div key={label} className="space-y-1">
          <div className="text-xs text-muted-foreground">{label}</div>
          <WorktreeCardLinkedItemsSection
            workspace={{ ...referenceWorkspace, linkedPR: null, linkedBitbucketPR: index + 1 }}
            review={referenceReview(index + 1, {
              provider: 'bitbucket',
              title: 'Improve workspace navigation',
              url: `https://bitbucket.org/example/demo/pull-requests/${index + 1}`,
              mergeable: 'UNKNOWN',
              baseRefName: 'release/workspace-navigation',
              reviewerVotes: votes
            })}
            showItems
            filter="reviews"
          />
        </div>
      ))}
    </div>
  )
})
