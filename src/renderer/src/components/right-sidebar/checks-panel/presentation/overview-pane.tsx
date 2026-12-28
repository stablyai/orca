import type { ComponentProps } from 'react'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { GitHubPRStackMap } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import { isDetailedChecksPanelReviewProvider } from '../review-state/checks-panel-review'
import { PullRequestDescriptionSection } from './pull-request-description-section'
import { PullRequestLabelsRow } from './pull-request-labels-row'
import { PullRequestReviewersRow } from './pull-request-reviewers-row'
import { SummaryOnlyHostedReviewChecks } from './summary-only-review-section'

type ReviewersProps = ComponentProps<typeof PullRequestReviewersRow>
type LabelsProps = ComponentProps<typeof PullRequestLabelsRow>
type SharedRowProps = Pick<ReviewersProps, 'repo' | 'target' | 'boundary' | 'onReload'>

type OverviewPaneProps = {
  review: HostedReviewInfo
  /** Null when the pull request is not part of a stack. */
  stackMap: ComponentProps<typeof GitHubPRStackMap> | null
  description: ComponentProps<typeof PullRequestDescriptionSection>
  /** Null when the review's exact repository is unknown, so no row could be read or saved. */
  properties:
    | (SharedRowProps & {
        reviewers: Omit<ReviewersProps, keyof SharedRowProps>
        labels: Omit<LabelsProps, keyof SharedRowProps>
      })
    | null
}

function OverviewProperties({
  reviewers,
  labels,
  ...shared
}: NonNullable<OverviewPaneProps['properties']>): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2 border-t border-border px-3 py-4">
      <PullRequestReviewersRow {...shared} {...reviewers} />
      <PullRequestLabelsRow {...shared} {...labels} />
    </div>
  )
}

/** The Pull request page's Overview tab. The tab panel around it scrolls. */
export function OverviewPane({
  review,
  stackMap,
  description,
  properties
}: OverviewPaneProps): React.JSX.Element {
  if (!isDetailedChecksPanelReviewProvider(review.provider)) {
    return <SummaryOnlyHostedReviewChecks review={review} />
  }
  return (
    <>
      {stackMap ? (
        <div className="px-3 pt-3">
          <GitHubPRStackMap {...stackMap} />
        </div>
      ) : null}
      <div className="px-3">
        <PullRequestDescriptionSection {...description} />
      </div>
      {properties ? <OverviewProperties {...properties} /> : null}
    </>
  )
}
