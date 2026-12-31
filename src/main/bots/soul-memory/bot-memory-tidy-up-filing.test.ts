import { describe, expect, it } from 'vitest'
import { applyBotMemoryChange } from '#shared/bot-memory-lines'
import { TIDY_UP_MAX_FILED } from './bot-memory-tidy-up'
import { checkTidyUpDraft } from './bot-memory-tidy-up-draft'

const fact = (n: number): string => `- 2026-01-${String((n % 28) + 1).padStart(2, '0')} fact ${n}`
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at)
const lines = (facts: number[]): string => `${facts.map(fact).join('\n')}\n`

describe('nightly memory tidy-up that files more than a night allows', () => {
  const before = lines(range(0, 40))
  const pointer = '- 2026-11-22 Older facts: memory/older.md'
  // Files the 25 oldest facts and keeps the rest, past the limit of 20 a night.
  const draft = {
    index: `${pointer}\n${lines(range(25, 40))}`,
    topics: new Map([['older', ['# Older facts', ...range(0, 25).map(fact)]]]),
    replaced: []
  }

  it('files the first lines it may and keeps the rest in MEMORY.md for the next night', () => {
    const checked = checkTidyUpDraft(before, draft)
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    const { topics, change } = checked.plan
    expect(topics.get('older')).toEqual(['# Older facts', ...range(0, TIDY_UP_MAX_FILED).map(fact)])
    const after = applyBotMemoryChange(before, change)
    for (const n of range(TIDY_UP_MAX_FILED, 40)) {
      expect(after).toContain(fact(n))
    }
    for (const n of range(0, TIDY_UP_MAX_FILED)) {
      expect(after).not.toContain(`${fact(n)}\n`)
    }
    expect(after).toContain(pointer)
  })

  it('files a line into every topic, so each new pointer has its file', () => {
    const later = '- 2026-11-22 Later facts: memory/later.md'
    const checked = checkTidyUpDraft(before, {
      index: `${pointer}\n${later}\n${lines(range(25, 40))}`,
      topics: new Map([
        ['older', range(0, 20).map(fact)],
        ['later', ['# Later facts', ...range(20, 25).map(fact)]]
      ]),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    const { topics, change } = checked.plan
    expect(topics.get('older')).toEqual(range(0, 19).map(fact))
    expect(topics.get('later')).toEqual(['# Later facts', fact(20)])
    const after = applyBotMemoryChange(before, change)
    expect(after).toContain(pointer)
    expect(after).toContain(later)
    expect(after).toContain(fact(19))
    expect(after).not.toContain(`${fact(20)}\n`)
  })
})

it('files a line given by its start whole, and keeps every line that starts the same', () => {
  const start = '- 2026-01-01 Weekly report for the harbor team, number'
  const long = `- 2026-01-02 Release steps, all of them: ${'check the label, then the box. '.repeat(200)}end`
  const before = `${long}\n${start} 1: 40 boxes\n${start} 2: 70 boxes\n`
  const pointer = '- 2026-11-22 Release steps: memory/release.md'
  const checked = checkTidyUpDraft(before, {
    index: `${pointer}\n${start}…\n`,
    topics: new Map([['release', [`${long.slice(0, 60)}…`]]]),
    replaced: []
  })
  if ('refused' in checked) {
    throw new Error(checked.refused)
  }
  expect(checked.plan.topics.get('release')).toEqual([long])
  expect(applyBotMemoryChange(before, checked.plan.change)).toBe(
    `${pointer}\n${start} 1: 40 boxes\n${start} 2: 70 boxes\n`
  )
})
