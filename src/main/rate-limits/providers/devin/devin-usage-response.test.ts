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

it('keeps distinct Unix-second deadlines and rejects malformed quota', () => {
  const planStatus = {
    dailyQuotaRemainingPercent: 75,
    dailyQuotaResetAtUnix: 1800000000,
    weeklyQuotaResetAtUnix: '1800604800'
  }
  expect(parseDevinUsageResponse({ userStatus: { planStatus } })).toMatchObject({
    session: { usedPercent: 25, resetsAt: 1800000000000 },
    weekly: { usedPercent: 100, resetsAt: 1800604800000 }
  })
  expect(
    parseDevinUsageResponse({
      userStatus: { planStatus: { ...planStatus, dailyQuotaRemainingPercent: 101 } }
    })
  ).toBeNull()
})
