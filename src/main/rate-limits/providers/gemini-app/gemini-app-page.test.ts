import { expect, it } from 'vitest'
import { geminiAppExpired } from '../../../../shared/agent-usage/gemini-app-usage'
import { parseGeminiAppUsage, type UsageCard } from './gemini-app-page'

const card: UsageCard = {
  language: 'en-US',
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  plans: ['PRO'],
  updates: ['Updated 2 minutes ago'],
  current: ['17% used', 'Resets at 11:07 PM'],
  weekly: ['63% used', 'Resets Jan 2 at 12:00 PM']
}
const fetched = new Date(2026, 11, 31, 23, 8).getTime()

it('anchors both windows to the source across midnight and the year boundary', () => {
  const usage = parseGeminiAppUsage(card, fetched)
  expect(usage).toEqual({
    status: 'ok',
    plan: 'PRO',
    current: { usedPercent: 17, resetsAt: new Date(2026, 11, 31, 23, 7).getTime() },
    weekly: { usedPercent: 63, resetsAt: new Date(2027, 0, 2, 12).getTime() },
    updatedAt: new Date(2026, 11, 31, 23, 6).getTime(),
    fetchedAt: fetched
  })
  expect(geminiAppExpired(usage, fetched)).toBe(true)
})

it('preserves zero and saturation without normalizing an impossible date', () => {
  expect(
    parseGeminiAppUsage(
      {
        ...card,
        current: ['0% used', 'Resets at 12:00 AM'],
        weekly: ['100% used', 'Resets Dec 32 at 1:00 AM']
      },
      fetched
    )
  ).toMatchObject({
    current: { usedPercent: 0, resetsAt: new Date(2027, 0, 1).getTime() },
    weekly: { usedPercent: 100, resetsAt: null }
  })
})

it('rejects ambiguous and missing values instead of silently filling in zero', () => {
  for (const current of [
    [],
    ['12% used', '17% used'],
    ['-1% used'],
    ['101% used'],
    ['NaN% used']
  ]) {
    expect(parseGeminiAppUsage({ ...card, current }, fetched)).toEqual({ status: 'unsupported' })
  }
})
