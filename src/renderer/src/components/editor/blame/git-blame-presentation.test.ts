import { describe, expect, it } from 'vitest'
import { formatLineBlameSummary } from './git-blame-presentation'

const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 11, 3)

function summaryForAge(days: number): string {
  return formatLineBlameSummary(
    {
      kind: 'commit',
      commit: {
        oid: 'abc1234',
        author: 'Ada',
        authorEmail: 'ada@example.com',
        authorTime: NOW - days * DAY_MS,
        summary: 'Change'
      }
    },
    NOW
  )
}

describe('formatLineBlameSummary', () => {
  it('says last year, not 12 months ago, for a commit just under a year old', () => {
    expect(summaryForAge(350)).toBe('Ada, last year')
    expect(summaryForAge(364)).toBe('Ada, last year')
  })

  it('keeps months for commits well under a year old', () => {
    expect(summaryForAge(60)).toBe('Ada, 2 months ago')
    expect(summaryForAge(340)).toBe('Ada, 11 months ago')
  })
})
