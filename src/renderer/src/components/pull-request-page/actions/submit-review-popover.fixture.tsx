import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PRSubmitReviewPopover } from './submit-review-popover'

async function openReview(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>('button[aria-label="Submit a review"]')
  if (!trigger) {
    throw new Error('Review trigger missing')
  }
  trigger.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

/** The review box as it opens from the PR header: Comment selected, so Submit waits for a summary. */
export const open = defineFixture({
  width: 420,
  render: () => (
    <div className="pb-80">
      <div className="flex h-11 items-center justify-end border-b border-border/60 px-6">
        <PRSubmitReviewPopover
          pending={false}
          headSha="a41c9e2"
          verdictReady
          reviewUrl="https://github.com/sample-org/sample-repo/pull/48/files"
          onSubmit={async () => false}
        />
      </div>
    </div>
  ),
  interact: openReview
})
