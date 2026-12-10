import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DiffCommentDraftCard } from '../../diff-comments/DiffCommentDraftCard'
import { SubmitReviewPopover } from './submit-review-popover'
import {
  addPendingReviewComment,
  clearPendingReview,
  pendingReviewKey,
  setPendingReviewSummary
} from './pending-review-store'

// Synthetic data only: invented repo, paths and comments.
const REVIEW_KEY = pendingReviewKey({
  repoId: 'fixture-repo',
  prRepo: { owner: 'sample-org', repo: 'sample-repo' },
  prNumber: 12
})

const HEAD_SHA = '0000000000000000000000000000000000000002'
const OLDER_SHA = '0000000000000000000000000000000000000001'

function seedPendingReview(commitId: string = HEAD_SHA): void {
  clearPendingReview(REVIEW_KEY)
  addPendingReviewComment(
    REVIEW_KEY,
    {
      path: 'src/panel/list.tsx',
      line: 14,
      body: 'This loop runs on every render; memoize it.',
      snippet: {
        startLine: 12,
        lines: ['  const rows = items.map((item) =>', '    format(item, locale)', '  )']
      }
    },
    commitId
  )
  addPendingReviewComment(
    REVIEW_KEY,
    {
      path: 'src/panel/row.tsx',
      line: 8,
      startLine: 4,
      body: 'Rename to match the other rows.',
      snippet: {
        startLine: 5,
        lines: ['export function Line({', '  item', '}: Props) {', '  return null']
      }
    },
    commitId
  )
  setPendingReviewSummary(REVIEW_KEY, 'Two small things before this lands.')
}

function Header({
  isDraft = false,
  viewerIsAuthor = false
}: {
  isDraft?: boolean
  viewerIsAuthor?: boolean
}): React.JSX.Element {
  return (
    <div className="flex h-[760px] justify-end bg-background p-3 text-foreground">
      <SubmitReviewPopover
        reviewKey={REVIEW_KEY}
        isDraft={isDraft}
        viewerIsAuthor={viewerIsAuthor}
        headSha={HEAD_SHA}
        repoPath="/fixture/sample-repo"
        repoId="fixture-repo"
        prNumber={12}
        prRepo={{ owner: 'sample-org', repo: 'sample-repo' }}
        onSubmitted={() => {}}
      />
    </div>
  )
}

async function openReview(frame: HTMLElement): Promise<void> {
  frame.querySelector<HTMLButtonElement>('button[aria-label="Review"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const empty = defineFixture({
  width: 600,
  setup: () => clearPendingReview(REVIEW_KEY),
  render: () => <Header />,
  interact: openReview
})

export const pending = defineFixture({
  width: 600,
  setup: () => seedPendingReview(),
  render: () => <Header />,
  interact: openReview
})

export const pushedSinceReviewStarted = defineFixture({
  width: 600,
  setup: () => seedPendingReview(OLDER_SHA),
  render: () => <Header />,
  interact: openReview
})

export const draftPullRequest = defineFixture({
  width: 600,
  setup: () => seedPendingReview(),
  render: () => <Header isDraft />,
  interact: openReview
})

// Why: the inline draft card caps at 420 px inside the diff.
export const ownPullRequest = defineFixture({
  width: 600,
  setup: () => seedPendingReview(),
  render: () => <Header viewerIsAuthor />,
  interact: openReview
})

export const lineCommentAddToReview = defineFixture({
  width: 460,
  render: () => (
    <div className="orca-diff-comment-inline h-[200px] bg-background text-foreground">
      <DiffCommentDraftCard
        lineNumber={14}
        placeholder="Add a review comment"
        submitLabel="Add to review"
        actions={{ primaryId: 'review', secondary: { id: 'single', label: 'Comment now' } }}
        initialBody="This loop runs on every render; memoize it."
        onCancel={() => {}}
        onSubmit={async () => true}
      />
    </div>
  )
})
