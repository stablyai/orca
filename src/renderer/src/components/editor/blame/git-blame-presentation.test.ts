import { describe, expect, it } from 'vitest'
import { blameHoverMarkdown, formatLineBlameSummary } from './git-blame-presentation'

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

describe('blameHoverMarkdown', () => {
  it('escapes only an "&" that starts a character reference', () => {
    const { value } = blameHoverMarkdown({
      ...commitWithSummary('Use &nbsp; &#x26; & see http://localhost:3000/?q=a&lang=en'),
      author: 'R&amp;D Bot'
    })
    expect(value).toContain('**R\\&amp;D Bot**')
    expect(value).toContain('Use \\&nbsp; \\&\\#x26; & see http://localhost:3000/?q=a&lang=en')
  })

  it('leaves an autolinked URL unchanged, even where it looks like a character reference', () => {
    const { value } = blameHoverMarkdown(
      commitWithSummary('see http://localhost:3000/?q=a&bogus;=b then &nbsp;')
    )
    expect(value).toContain('see http://localhost:3000/?q=a&bogus;=b then \\&nbsp;')
  })
})

function commitWithSummary(summary: string) {
  return { oid: 'abc1234def', author: 'Ada', authorEmail: '', authorTime: NOW, summary }
}
