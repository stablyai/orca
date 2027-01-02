import type { ComponentProps } from 'react'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { GitHubPRStackMap } from '../../hosted-review/provider-actions/GitHubPRStackMap'
import { overviewLabels, overviewReviewers } from '../review-data/overview-properties'
import { labelRules } from '../review-data/pull-request-label-edits'
import { useKnownProperty } from '../review-data/pull-request-property-edits'
import { reviewerRules } from '../review-data/pull-request-reviewer-edits'
import type { PullRequestSidebarDetailStates } from '../review-data/pull-request-sidebar-detail-state'
import type {
  ExactHostedReview,
  useHostedReviewAccess
} from '../review-data/use-hosted-review-access'
import { isDetailedChecksPanelReviewProvider } from '../review-state/checks-panel-review'
import { PullRequestDescriptionSection } from './pull-request-description-section'
import { PullRequestLabelsRow } from './pull-request-labels-row'
import { PullRequestReviewersRow } from './pull-request-reviewers-row'
import { SummaryOnlyHostedReviewChecks } from './summary-only-review-section'

type OverviewPaneProps = {
  review: HostedReviewInfo
  /** Null when the pull request is not part of a stack. */
  stackMap: ComponentProps<typeof GitHubPRStackMap> | null
  /** What the person may do, and the exact review every row saves to. */
  permissions: ReturnType<typeof useHostedReviewAccess>
  /** The description, and GitHub's own copy of the reviewers and labels. */
  details: Pick<PullRequestSidebarDetailStates, 'description' | 'reviewers'>
  /** When the read behind `details` began. */
  detailsReadAt: number
  onReloadDetails: () => void
  onSaveDescription: ComponentProps<typeof PullRequestDescriptionSection>['onSave']
  /** The scrolling panel, which the lists must stay inside. */
  boundary: Element | null
}

function OverviewProperties({
  exact,
  permissions,
  details,
  detailsReadAt,
  onReloadDetails,
  boundary
}: Pick<OverviewPaneProps, 'permissions' | 'detailsReadAt' | 'onReloadDetails' | 'boundary'> & {
  exact: ExactHostedReview
  details: PullRequestSidebarDetailStates['reviewers']
}): React.JSX.Element | null {
  const { access, reload, onChanged, setLabels } = permissions
  const copy = { state: details, readAt: detailsReadAt }
  const knownReviewers = useKnownProperty(reviewerRules, exact.reviewKey)
  const knownLabels = useKnownProperty(labelRules, exact.reviewKey)
  const reviewers = overviewReviewers(permissions, knownReviewers, copy)
  const labels = overviewLabels(permissions, knownLabels, copy)
  const known = access === 'legacy' ? null : access
  // An older server doesn't send the author with the permissions.
  const authorInDetails = details.status === 'loaded' ? details.data.item?.author : null
  const shared = { ...exact, boundary, onChanged }
  if (!reviewers && !labels) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 border-t border-border px-3 py-4">
      {reviewers ? (
        <PullRequestReviewersRow
          {...shared}
          reviewers={reviewers.state}
          readAt={reviewers.readAt}
          canEdit={reviewers.canEdit}
          onReload={reviewers.fromDetails ? onReloadDetails : reload}
          author={known?.author ?? authorInDetails ?? null}
          allowsMultiple={known?.allowsMultipleReviewers ?? true}
        />
      ) : null}
      {labels ? (
        <PullRequestLabelsRow
          {...shared}
          labels={labels.state}
          readAt={labels.readAt}
          canEdit={labels.canEdit}
          onReload={labels.fromDetails ? onReloadDetails : reload}
          setLabels={setLabels}
        />
      ) : null}
    </div>
  )
}

/** The Pull request page's Overview tab. The tab panel around it scrolls. */
export function OverviewPane({
  review,
  stackMap,
  permissions,
  details,
  detailsReadAt,
  onReloadDetails,
  onSaveDescription,
  boundary
}: OverviewPaneProps): React.JSX.Element {
  if (!isDetailedChecksPanelReviewProvider(review.provider)) {
    return <SummaryOnlyHostedReviewChecks review={review} />
  }
  const { access, exact } = permissions
  return (
    <>
      {stackMap ? (
        <div className="px-3 pt-3">
          <GitHubPRStackMap {...stackMap} />
        </div>
      ) : null}
      <div className="px-3">
        <PullRequestDescriptionSection
          reviewKey={exact?.reviewKey ?? review.url}
          description={details.description}
          githubRepo={exact?.target.provider === 'github' ? exact.target.prRepo : null}
          // Whoever may change the draft state may change the text. An older server can't tell. Typed text
          // waits under the exact review, so nobody can type before that is known.
          canEdit={Boolean(exact && (access === 'legacy' || access?.canChangeDraft))}
          onSave={onSaveDescription}
          onRetry={onReloadDetails}
        />
      </div>
      {exact ? (
        <OverviewProperties
          exact={exact}
          permissions={permissions}
          details={details.reviewers}
          detailsReadAt={detailsReadAt}
          onReloadDetails={onReloadDetails}
          boundary={boundary}
        />
      ) : null}
    </>
  )
}
