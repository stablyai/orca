import type { HostedReviewSummary } from '#shared/source-control/hosted-review/hosted-review-contracts'

export async function reportChecksCreateFailure({
  createdReview,
  panelShowsReview,
  linkReview,
  showInline,
  showToast
}: {
  createdReview?: HostedReviewSummary
  panelShowsReview: boolean
  linkReview: (number: number, url: string) => Promise<void>
  showInline: () => void
  showToast: () => void
}): Promise<void> {
  if (!createdReview?.url) {
    showInline()
    return
  }
  // Linking replaces the composer and can spend time refreshing the review.
  if (panelShowsReview) {
    showToast()
  }
  if (createdReview.number) {
    await linkReview(createdReview.number, createdReview.url)
  }
}
