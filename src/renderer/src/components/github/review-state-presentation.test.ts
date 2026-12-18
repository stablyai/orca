import { describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Translate } from '@/i18n/use-translate'
import { getReviewIconTone, getReviewStateIcon } from './review-state-presentation'
import { formatHostedReviewHeaderLabel } from '../right-sidebar/source-control/review/hosted-review-header-chrome'

const identityTranslate: Translate = (_key, defaultValue) => defaultValue

const BASE_REVIEW: HostedReviewInfo = {
  provider: 'github',
  number: 1234,
  title: 'Example PR',
  state: 'open',
  url: 'https://example.com/pr/1234',
  status: 'neutral',
  updatedAt: '2026-12-01T00:00:00Z',
  mergeable: 'MERGEABLE'
}

describe('getReviewIconTone', () => {
  it('uses WCAG >=3:1 CI tones for open reviews and distinguishes failure, pending, success, and cancelled', () => {
    expect(getReviewIconTone({ state: 'open', status: 'failure' })).toBe(
      'text-rose-600/90 dark:text-rose-400/90'
    )
    expect(getReviewIconTone({ state: 'open', status: 'pending' })).toBe(
      'text-amber-700/90 dark:text-amber-500/85'
    )
    expect(
      getReviewIconTone({
        state: 'open',
        status: 'pending',
        checksSummary: {
          state: 'pending',
          total: 2,
          passed: 1,
          failed: 0,
          pending: 1,
          neutral: 0,
          actionRequired: 1
        }
      })
    ).toBe('text-amber-700/90 dark:text-amber-500/85')
    expect(getReviewIconTone({ state: 'open', status: 'success' })).toBe(
      'text-emerald-600 dark:text-emerald-500/80'
    )
    expect(getReviewIconTone({ state: 'open', status: 'neutral' })).toBe(
      'text-emerald-600 dark:text-emerald-500/80'
    )
    expect(
      getReviewIconTone({
        state: 'open',
        status: 'failure',
        checksSummary: {
          state: 'failure',
          total: 2,
          passed: 1,
          failed: 1,
          pending: 0,
          neutral: 0,
          cancelled: 1
        }
      })
    ).toBe('text-muted-foreground/80 dark:text-muted-foreground/75')
  })

  it('ignores CI status for non-open states and when showChecks is false', () => {
    for (const status of ['failure', 'pending', 'success', 'neutral'] as const) {
      expect(getReviewIconTone({ state: 'draft', status })).toBe(
        'text-muted-foreground/80 dark:text-muted-foreground/75'
      )
      expect(getReviewIconTone({ state: 'closed', status })).toBe(
        'text-muted-foreground/80 dark:text-muted-foreground/75'
      )
      expect(getReviewIconTone({ state: 'merged', status })).toBe(
        'text-purple-600/70 dark:text-purple-400/80'
      )
    }
    expect(getReviewIconTone({ state: 'open', status: 'failure' }, { showChecks: false })).toBe(
      'text-emerald-600 dark:text-emerald-500/80'
    )
    expect(getReviewIconTone({})).toBe('text-muted-foreground/80 dark:text-muted-foreground/75')
    expect(getReviewIconTone({ status: 'success' })).toBe(
      'text-muted-foreground/80 dark:text-muted-foreground/75'
    )
    expect(getReviewIconTone({ state: 'open', inMergeQueue: true, status: 'success' })).toBe(
      'text-amber-600 dark:text-amber-400'
    )
    expect(getReviewStateIcon('open', true)).not.toBeNull()
    expect(getReviewStateIcon('merged', true)).toBe(getReviewStateIcon('merged'))
  })
})

describe('formatHostedReviewHeaderLabel', () => {
  it('prefixes every label with the visible PR/MR #number and appends localized CI or lifecycle status', () => {
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'open', status: 'failure' },
        identityTranslate
      )
    ).toBe('PR #1234 · Checks failing')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'open', status: 'pending' },
        identityTranslate
      )
    ).toBe('PR #1234 · Checks pending')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'open', status: 'success' },
        identityTranslate
      )
    ).toBe('PR #1234 · Checks passing')
    expect(
      formatHostedReviewHeaderLabel(
        {
          ...BASE_REVIEW,
          state: 'open',
          status: 'failure',
          checksSummary: {
            state: 'failure',
            total: 1,
            passed: 0,
            failed: 1,
            pending: 0,
            neutral: 0,
            cancelled: 1
          }
        },
        identityTranslate
      )
    ).toBe('PR #1234 · Checks canceled')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'open', status: 'neutral' },
        identityTranslate
      )
    ).toBe('PR #1234 · Open')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, provider: 'gitlab', state: 'open', status: 'failure' },
        identityTranslate
      )
    ).toBe('MR #1234 · Checks failing')
  })

  it('omits CI status for draft, merged, and closed reviews', () => {
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'draft', status: 'failure' },
        identityTranslate
      )
    ).toBe('PR #1234 · Draft')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'merged', status: 'failure' },
        identityTranslate
      )
    ).toBe('PR #1234 · Merged')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'open', inMergeQueue: true, status: 'success' },
        identityTranslate
      )
    ).toBe('PR #1234 · In merge queue')
    expect(
      formatHostedReviewHeaderLabel(
        { ...BASE_REVIEW, state: 'closed', status: 'failure' },
        identityTranslate
      )
    ).toBe('PR #1234 · Closed')
  })
})
