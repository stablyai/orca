import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import type { ChecksPanelReviewStateInput } from '../review-state/checks-panel-review-state-model'
import { getChecksPanelReviewState } from './checks-panel-empty-state'
import { ChecksPanelEmptyNotice } from './checks-panel-empty-notice'
import { ChecksPanelRetryButton } from './checks-panel-recovery-buttons'
import { PullRequestPageSkeleton } from './pull-request-page-skeleton'

const BASE: ChecksPanelReviewStateInput = {
  operationLabel: null,
  reviewLabel: 'pull request',
  reviewShortLabel: 'PR',
  providerName: 'GitHub',
  isGitHubProvider: true,
  reviewLookup: 'not_found',
  openReviewUrl: null,
  eligibilityBlockedReason: null,
  confirmedReadiness: false,
  confirmedNeedsPush: false,
  branchHasNoCommits: false,
  eligibilityPending: false,
  gitStatusPhase: 'ready',
  hasUpstream: true,
  hasCurrentBranch: true
}

const retry = { refreshing: false, labelIsRefresh: false, disabled: false, onRetry: () => {} }
const stateAt = (width: number, input: Partial<ChecksPanelReviewStateInput>) =>
  defineFixture({
    width: width + 32,
    render: () => {
      const s = getChecksPanelReviewState({ ...BASE, ...input })
      return (
        <div className="flex h-[560px] flex-col bg-sidebar">
          {s.loading ? (
            <PullRequestPageSkeleton label={s.title} />
          ) : (
            <ChecksPanelEmptyNotice kind={s.kind} title={s.title} description={s.description}>
              {s.kind === 'not_connected' && (
                <>
                  <Button size="sidebar-action">Connect GitHub</Button>
                  <ChecksPanelRetryButton {...retry} />
                </>
              )}
            </ChecksPanelEmptyNotice>
          )}
        </div>
      )
    }
  })

const pair = (input: Partial<ChecksPanelReviewStateInput>) =>
  [stateAt(350, input), stateAt(220, input)] as const
const blocked = (reason: ChecksPanelReviewStateInput['eligibilityBlockedReason']) =>
  pair({ eligibilityBlockedReason: reason })
export const [noCommits350, noCommits220] = pair({ branchHasNoCommits: true })
export const [uncommitted350, uncommitted220] = blocked('dirty')
export const [defaultBranch350, defaultBranch220] = blocked('default_branch')
export const [notConnected350, notConnected220] = blocked('auth_required')
export const loadingLinkedReview = stateAt(350, {
  reviewLookup: 'positive_unresolved',
  eligibilityBlockedReason: undefined,
  refresh: { status: 'in-flight' }
})
