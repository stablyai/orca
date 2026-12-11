import { describe, expect, it } from 'vitest'
import { applyBotMemoryChange } from '../../shared/bot-memory-lines'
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

  it('archives nothing for the lines it left in MEMORY.md', () => {
    const checked = checkTidyUpDraft(before, draft)
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    const removed = checked.plan.change.removed.map(({ line }) => line.trimEnd())
    expect(removed).toEqual(range(0, TIDY_UP_MAX_FILED).map(fact))
  })

  it('holds back a new pointer to a topic that files nothing tonight', () => {
    const later = '- 2026-11-22 Later facts: memory/later.md'
    const checked = checkTidyUpDraft(before, {
      index: `${pointer}\n${later}\n${lines(range(25, 40))}`,
      topics: new Map([
        ['older', range(0, TIDY_UP_MAX_FILED).map(fact)],
        ['later', ['# Later facts', ...range(TIDY_UP_MAX_FILED, 25).map(fact)]]
      ]),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    expect([...checked.plan.topics.keys()]).toEqual(['older'])
    const after = applyBotMemoryChange(before, checked.plan.change)
    expect(after).toContain(pointer)
    expect(after).not.toContain(later)
  })

  it('keeps an existing pointer when its new wording waits for its topic', () => {
    const old = '- 2026-01-01 Later notes: memory/later.md'
    const renamed = '- 2026-01-01 Later and project notes: memory/later.md'
    const checked = checkTidyUpDraft(`${old}\n${before}`, {
      index: `${pointer}\n${renamed}\n${lines(range(25, 40))}`,
      topics: new Map([
        ['older', range(0, TIDY_UP_MAX_FILED).map(fact)],
        ['later', range(TIDY_UP_MAX_FILED, 25).map(fact)]
      ]),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    const after = applyBotMemoryChange(`${old}\n${before}`, checked.plan.change)
    expect(after).toContain(old)
    expect(after).not.toContain(renamed)
  })

  it('still takes out a fact naming that topic when its replacement names none', () => {
    const old = '- 2026-01-01 Exports go to memory/later.md'
    const now = '- 2026-01-01 Exports go to exports/current.json'
    const checked = checkTidyUpDraft(`${old}\n${before}`, {
      index: `${pointer}\n${now}\n${lines(range(25, 40))}`,
      topics: new Map([
        ['older', range(0, TIDY_UP_MAX_FILED).map(fact)],
        ['later', range(TIDY_UP_MAX_FILED, 25).map(fact)]
      ]),
      replaced: [old]
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    const after = applyBotMemoryChange(`${old}\n${before}`, checked.plan.change)
    expect(after).toContain(now)
    expect(after).not.toContain(old)
  })

  it('keeps each old pointer that a held-back combined pointer rewords', () => {
    const later = '- 2026-01-01 Later notes: memory/later.md'
    const other = '- 2026-01-01 Other notes: memory/other.md'
    const combined = '- 2026-01-01 Notes: memory/later.md and memory/other.md'
    const start = `${later}\n${other}\n${before}`
    const checked = checkTidyUpDraft(start, {
      index: `${pointer}\n${combined}\n${lines(range(25, 40))}`,
      topics: new Map([
        ['older', range(0, TIDY_UP_MAX_FILED).map(fact)],
        ['later', range(TIDY_UP_MAX_FILED, 23).map(fact)],
        ['other', range(23, 25).map(fact)]
      ]),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    const after = applyBotMemoryChange(start, checked.plan.change)
    expect(after).toContain(later)
    expect(after).toContain(other)
    expect(after).not.toContain(combined)
  })
})
