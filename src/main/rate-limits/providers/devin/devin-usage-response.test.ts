import { expect, it } from 'vitest'
import { parseDevinUsageResponse } from './devin-usage-response'

it('distinguishes exhausted quota from an absent or hidden quota window', () => {
  const planStatus = {
    dailyQuotaResetAtUnix: '1791360000',
    weeklyQuotaRemainingPercent: 72
  }
  expect(parseDevinUsageResponse({ userStatus: { planStatus } })).toMatchObject({
    session: { usedPercent: 100, windowMinutes: 1440, resetsAt: 1791360000000 },
    weekly: { usedPercent: 28, windowMinutes: 10080, resetsAt: null }
  })
  expect(
    parseDevinUsageResponse({
      userStatus: { planStatus },
      planInfo: { planName: 'Max', hideDailyQuota: true }
    })
  ).toMatchObject({ session: null, planType: 'Max' })
  expect(parseDevinUsageResponse({ userStatus: {} })).toMatchObject({ session: null, weekly: null })
})
