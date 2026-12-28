import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import { getChecksPanelReviewState } from './checks-panel-empty-state'
import { ChecksPanelEmptyNotice } from './checks-panel-empty-notice'
import { ChecksPanelRetryButton } from './checks-panel-recovery-buttons'
import { PullRequestPageSkeleton } from './pull-request-page-skeleton'

type Input = Parameters<typeof getChecksPanelReviewState>[0]
const COPY = { reviewLabel: 'pull request', reviewShortLabel: 'PR', providerName: 'GitHub' }
const REPO = { isGitHubProvider: true, hasCurrentBranch: true, branchHasNoCommits: false }
const READY = { confirmedReadiness: false, confirmedNeedsPush: false, eligibilityPending: false }
const EMPTY = { operationLabel: null, openReviewUrl: null, eligibilityBlockedReason: undefined }
const ST = { reviewLookup: 'not_found', gitStatusPhase: 'ready', hasUpstream: true } as const
const BASE: Input = { ...COPY, ...REPO, ...READY, ...EMPTY, ...ST }
const retry = { refreshing: false, labelIsRefresh: false, disabled: false, onRetry: () => {} }
const stateAt = (width: number, input: Partial<Input>) =>
  defineFixture({
    width: width + 32,
    render: () => {
      const s = getChecksPanelReviewState({ ...BASE, ...input })
      return (
        <div className="flex h-[560px] flex-col bg-sidebar">
          {s.loading ? (
            <PullRequestPageSkeleton label={s.title} />
          ) : (
            <ChecksPanelEmptyNotice {...s}>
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
const blocked = (width: number, eligibilityBlockedReason: Input['eligibilityBlockedReason']) =>
  stateAt(width, { eligibilityBlockedReason })
export const noCommits350 = stateAt(350, { branchHasNoCommits: true })
export const noCommits220 = stateAt(220, { branchHasNoCommits: true })
export const uncommitted350 = blocked(350, 'dirty')
export const uncommitted220 = blocked(220, 'dirty')
export const defaultBranch350 = blocked(350, 'default_branch')
export const defaultBranch220 = blocked(220, 'default_branch')
export const notConnected350 = blocked(350, 'auth_required')
export const notConnected220 = blocked(220, 'auth_required')
const loading = { reviewLookup: 'positive_unresolved', refresh: { status: 'in-flight' } } as const
export const loadingLinkedReview = stateAt(350, loading)
