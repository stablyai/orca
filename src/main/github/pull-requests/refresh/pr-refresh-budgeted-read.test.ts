import { afterEach, expect, it } from 'vitest'
import { setPRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import { takeBudgetedPRReadStart } from './pr-refresh-coordinator'

afterEach(() => {
  setPRAutoRefreshCadence('default')
})

it('admits re-checks only within half the background budget and never while Auto-refresh is Off', () => {
  setPRAutoRefreshCadence('off')
  expect(takeBudgetedPRReadStart()).toBe(false)
  setPRAutoRefreshCadence('default')
  let admitted = 0
  while (takeBudgetedPRReadStart() && admitted < 100) {
    admitted += 1
  }
  expect(admitted).toBe(10)
})
