import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SourceControlPRSummary } from './pr-summary'

const noop = () => {}

const BASE_REVIEW: HostedReviewInfo = {
  provider: 'github',
  number: 482,
  title: 'Add retry backoff to the sync worker',
  state: 'open',
  url: 'https://github.com/sample-org/sample-repo/pull/482',
  status: 'failure',
  updatedAt: '2026-12-11T10:00:00Z',
  mergeable: 'MERGEABLE',
  baseRefName: 'main',
  checksSummary: {
    state: 'failure',
    passed: 3,
    failed: 1,
    cancelled: 0,
    pending: 1,
    actionRequired: 0,
    neutral: 0,
    total: 5
  }
}

export const states = defineFixture({
  viewport: { width: 320, height: 340 },
  render: () => (
    <TooltipProvider>
      <div className="w-[300px] border border-border bg-background">
        <SourceControlPRSummary
          review={BASE_REVIEW}
          worktreeId="repo-1::/tmp/wt"
          commentCountOverride={2}
          onOpenPRTab={noop}
          onFixChecks={noop}
        />
        <SourceControlPRSummary
          review={{
            ...BASE_REVIEW,
            status: 'pending',
            checksSummary: {
              state: 'pending',
              passed: 3,
              failed: 0,
              cancelled: 0,
              pending: 2,
              actionRequired: 0,
              neutral: 0,
              total: 5
            }
          }}
          worktreeId="repo-1::/tmp/wt"
          commentCountOverride={2}
          onOpenPRTab={noop}
          onFixChecks={noop}
        />
        <SourceControlPRSummary
          review={{
            ...BASE_REVIEW,
            state: 'merged',
            status: 'success'
          }}
          worktreeId="repo-1::/tmp/wt"
          onOpenPRTab={noop}
          onFixChecks={noop}
        />
        <SourceControlPRSummary
          review={{
            ...BASE_REVIEW,
            state: 'draft',
            title: 'Draft: refactor workspace layout persistence across paired hosts and mobile',
            status: 'success',
            checksSummary: {
              state: 'success',
              passed: 4,
              failed: 0,
              cancelled: 0,
              pending: 0,
              actionRequired: 0,
              neutral: 0,
              total: 4
            }
          }}
          worktreeId="repo-1::/tmp/wt"
          onOpenPRTab={noop}
          onFixChecks={noop}
        />
      </div>
    </TooltipProvider>
  )
})
