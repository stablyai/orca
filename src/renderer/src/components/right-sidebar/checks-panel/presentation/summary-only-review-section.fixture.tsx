import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { ChecksPanelReviewHeader } from './review-header'
import { ChecksPanelUpdatedAtMetadata } from './checks-panel-updated-at-metadata'
import {
  SummaryOnlyHostedReviewChecks,
  SummaryOnlyReviewActions
} from './summary-only-review-section'

const noop = (): void => {}

function SummaryOnlyPreview({
  review,
  providerName
}: {
  review: HostedReviewInfo
  providerName: string
}): React.JSX.Element {
  return (
    <div className="bg-sidebar text-foreground">
      <div className="space-y-2.5 border-b border-border px-3 py-3">
        <ChecksPanelReviewHeader
          review={review}
          isRefreshing={false}
          canUnlinkReview
          canLinkAnotherReview={false}
          modifierHintDestination={null}
          onRefresh={noop}
          onOpenReview={noop}
          onUnlinkReview={noop}
          onLinkAnotherReview={noop}
        />
        <div className="text-[12px] leading-snug text-foreground">{review.title}</div>
        <ChecksPanelUpdatedAtMetadata reviewShortLabel="PR" updatedAt={review.updatedAt} />
        <SummaryOnlyReviewActions providerName={providerName} onOpenReview={noop} />
      </div>
      <SummaryOnlyHostedReviewChecks review={review} providerName={providerName} />
    </div>
  )
}

const bitbucketMixed: HostedReviewInfo = {
  provider: 'bitbucket',
  number: 42,
  title: 'Handle empty workspace cache on reconnect',
  state: 'open',
  url: 'https://example.com/bitbucket/pr/42',
  status: 'failure',
  checksSummary: {
    state: 'failure',
    total: 5,
    passed: 3,
    failed: 1,
    cancelled: 0,
    pending: 1,
    neutral: 0
  },
  updatedAt: '2026-12-20T12:00:00Z',
  mergeable: 'MERGEABLE'
}

const bitbucketPassing: HostedReviewInfo = {
  ...bitbucketMixed,
  number: 43,
  title: 'Preserve sidebar selection after refresh',
  status: 'success',
  checksSummary: {
    state: 'success',
    total: 4,
    passed: 4,
    failed: 0,
    cancelled: 0,
    pending: 0,
    neutral: 0
  }
}

const giteaNoChecks: HostedReviewInfo = {
  provider: 'gitea',
  number: 18,
  title: 'Document local repository bootstrap steps',
  state: 'open',
  url: 'https://example.com/gitea/pulls/18',
  status: 'neutral',
  updatedAt: '2026-12-20T12:00:00Z',
  mergeable: 'UNKNOWN'
}

const bitbucketEmpty: HostedReviewInfo = {
  ...bitbucketPassing,
  number: 44,
  title: 'Add retry backoff for remote sync',
  status: 'neutral',
  checksSummary: {
    state: 'none',
    total: 0,
    passed: 0,
    failed: 0,
    cancelled: 0,
    pending: 0,
    neutral: 0
  }
}

export const bitbucketFailing = defineFixture({
  width: 320,
  render: () => <SummaryOnlyPreview review={bitbucketMixed} providerName="Bitbucket" />
})

export const bitbucketAllPassing = defineFixture({
  width: 320,
  render: () => <SummaryOnlyPreview review={bitbucketPassing} providerName="Bitbucket" />
})

export const bitbucketNoChecks = defineFixture({
  width: 320,
  render: () => <SummaryOnlyPreview review={bitbucketEmpty} providerName="Bitbucket" />
})

export const giteaWithoutChecks = defineFixture({
  width: 320,
  render: () => <SummaryOnlyPreview review={giteaNoChecks} providerName="Gitea" />
})
