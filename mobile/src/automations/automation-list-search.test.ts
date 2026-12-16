import { describe, expect, it } from 'vitest'
import {
  buildAutomationSearchIndex,
  searchAutomations,
  type AutomationSearchFields
} from './automation-list-search'

const ROWS: AutomationSearchFields[] = [
  {
    name: 'Nightly triage',
    subtitle: 'Daily at 9:00 AM · acme-web',
    agent: 'Claude',
    prompt: 'Label new issues and close duplicates.'
  },
  {
    name: 'Café menu sync',
    subtitle: 'Hourly · café-site',
    agent: 'Codex',
    prompt: 'Pull the latest menu.'
  },
  {
    name: 'Inbox cleanup',
    subtitle: 'The project was removed',
    agent: 'Claude',
    prompt: `${'Archive resolved alerts and summarize the rest. '.repeat(3)}\nThen post flaky tests.`
  },
  { name: '每日自动整理', subtitle: 'Weekdays · docs', agent: 'Claude', prompt: '' }
]

const index = buildAutomationSearchIndex(ROWS, (row) => row)
const names = (query: string) => searchAutomations(index, query).map((match) => match.row.name)

describe('searchAutomations', () => {
  it('shows every row, unmarked, for an empty or blank query', () => {
    for (const query of ['', '   ']) {
      const matches = searchAutomations(index, query)
      expect(matches.map((match) => match.row)).toEqual(ROWS)
      expect(matches.every((match) => match.nameRanges.length === 0)).toBe(true)
    }
  })

  it('ignores case and accents, marking the name', () => {
    const [match] = searchAutomations(index, 'CAFE')
    expect(match?.row.name).toBe('Café menu sync')
    expect(match?.nameRanges).toEqual([{ start: 0, end: 4 }])
  })

  it('matches words across the name and the line under it, marking each', () => {
    const [match, ...rest] = searchAutomations(index, 'acme nightly')
    expect(rest).toEqual([])
    expect(match?.nameRanges).toEqual([{ start: 0, end: 7 }])
    expect(match?.subtitleRanges).toEqual([{ start: 19, end: 23 }])
  })

  it('finds a row by its agent with nothing to mark', () => {
    const [match, ...rest] = searchAutomations(index, 'codex')
    expect(rest).toEqual([])
    expect(match).toMatchObject({ nameRanges: [], subtitleRanges: [], promptSnippet: null })
  })

  it('finds an orphan row by the issue its line shows', () => {
    expect(names('removed')).toEqual(['Inbox cleanup'])
  })

  it('shows a one-line prompt snippet around a prompt-only match', () => {
    const [match] = searchAutomations(index, 'flaky')
    const snippet = match?.promptSnippet
    expect(snippet?.text.startsWith('…')).toBe(true)
    expect(snippet?.text).not.toContain('\n')
    const range = snippet!.ranges[0]!
    expect(snippet!.text.slice(range.start, range.end)).toBe('flaky')
  })

  it('leaves the line alone when something the row shows matched', () => {
    const [match] = searchAutomations(index, 'triage duplicates')
    expect(match?.nameRanges).toEqual([{ start: 8, end: 14 }])
    expect(match?.promptSnippet).toBeNull()
  })

  it('searches only the start of a long prompt', () => {
    const long = buildAutomationSearchIndex(
      [{ name: 'Long', subtitle: '', agent: '', prompt: `${'x'.repeat(2048)} needle` }],
      (row) => row
    )
    expect(searchAutomations(long, 'needle')).toEqual([])
  })

  it('matches a CJK phrase inside a name', () => {
    expect(names('自动')).toEqual(['每日自动整理'])
  })

  it('caps a huge pasted query', () => {
    expect(names(`nightly${' '.repeat(300)}zzz`)).toEqual(['Nightly triage'])
  })
})
