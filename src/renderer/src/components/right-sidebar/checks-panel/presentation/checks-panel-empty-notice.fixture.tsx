import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import type { ChecksPanelReviewStateInput } from '../review-state/checks-panel-review-state-model'
import { getChecksPanelReviewState } from './checks-panel-empty-state'
import { ChecksPanelEmptyNotice } from './checks-panel-empty-notice'
import { ChecksPanelRetryButton } from './checks-panel-recovery-buttons'
import { PullRequestPageSkeleton } from './pull-request-page-skeleton'

const FRAME_PADDING = 32
const INPUT: ChecksPanelReviewStateInput = {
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

const stateAt = (width: number, input: Partial<ChecksPanelReviewStateInput>): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    render: () => {
      const state = getChecksPanelReviewState({ ...INPUT, ...input })
      return (
        <div className="flex h-[560px] flex-col bg-sidebar">
          {state.loading ? (
            <PullRequestPageSkeleton label={state.title} />
          ) : (
            <ChecksPanelEmptyNotice
              kind={state.kind}
              title={state.title}
              description={state.description}
            >
              {state.kind === 'not_connected' ? (
                <>
                  <Button size="sidebar-action">Connect GitHub</Button>
                  <ChecksPanelRetryButton
                    refreshing={false}
                    labelIsRefresh={false}
                    disabled={false}
                    onRetry={() => {}}
                  />
                </>
              ) : null}
            </ChecksPanelEmptyNotice>
          )}
        </div>
      )
    }
  })

const NO_COMMITS = { branchHasNoCommits: true }
const DIRTY = { eligibilityBlockedReason: 'dirty' } as const
const ON_DEFAULT = { eligibilityBlockedReason: 'default_branch' } as const
const SIGNED_OUT = { eligibilityBlockedReason: 'auth_required' } as const

export const noCommits350 = stateAt(350, NO_COMMITS)
export const noCommits220 = stateAt(220, NO_COMMITS)
export const uncommitted350 = stateAt(350, DIRTY)
export const uncommitted220 = stateAt(220, DIRTY)
export const defaultBranch350 = stateAt(350, ON_DEFAULT)
export const defaultBranch220 = stateAt(220, ON_DEFAULT)
export const notConnected350 = stateAt(350, SIGNED_OUT)
export const notConnected220 = stateAt(220, SIGNED_OUT)
export const loadingLinkedReview = stateAt(350, {
  reviewLookup: 'positive_unresolved',
  eligibilityBlockedReason: undefined,
  refresh: { status: 'in-flight' }
})
