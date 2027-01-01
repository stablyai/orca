import { describe, expect, it } from 'vitest'
import { applyBotMemoryChange } from '#shared/bot-memory-lines'
import { TIDY_UP_FAILURES, TIDY_UP_MAX_FILED } from './bot-memory-tidy-up'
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

describe('nightly memory tidy-up that names lines by their number', () => {
  const start = '- 2026-01-01 Weekly report for the harbor team, number'
  const facts = [`${start} 1: ${'check the label. '.repeat(200)}end`, `${start} 2: 70 boxes…`]
  const before = `# Memory\n${facts.join('\n')}\n- Never ship on a Friday\n\`\`\`\n- an example\n\`\`\`\n`
  const pointer = '- 2026-11-22 Harbor reports: memory/harbor.md'
  const check = (index: string[], harbor: string[]) =>
    checkTidyUpDraft(before, {
      index: `${index.join('\n')}\n`,
      topics: new Map([['harbor', harbor]]),
      replaced: []
    })

  it('files exactly the named line, whole, and leaves the others as they are', () => {
    const checked = check(['# Memory', pointer, 'L3', '- [L4]'], ['# Harbor', '[L2]'])
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    expect(checked.plan.topics.get('harbor')).toEqual(['# Harbor', facts[0]])
    expect(applyBotMemoryChange(before, checked.plan.change)).toBe(
      before.replace(facts[0], pointer)
    )
  })

  it.each(['[L2-L3]', '[L2, L3]', '[L2 to L3]', '`[L2]`', '**[L2]**', 'L2-L3', 'L2, L3'])(
    'refuses %j instead of keeping it as a fact',
    (line) => {
      const others = range(0, 12).map(fact)
      const memory = `# Memory\n${facts.join('\n')}\n${others.join('\n')}\n`
      const index = `${line}\n${others.join('\n')}\n`
      expect(checkTidyUpDraft(memory, { index, topics: new Map(), replaced: [] })).toEqual({
        refused: TIDY_UP_FAILURES.noDraft
      })
    }
  )

  it('reads a line MEMORY.md has as itself, also when it starts like a number', () => {
    const memory = `- [L2] is the pump label\n${facts[1]}\n\`\`\`\n[L1] log entry\n\`\`\`\n`
    const checked = checkTidyUpDraft(memory, { index: memory, topics: new Map(), replaced: [] })
    expect('plan' in checked && checked.plan.change).toEqual({ added: [], removed: [] })
  })

  it.each([
    ['unchanged', '- 2026-01-02 [L1]', true],
    ['new', '- 2026-12-31 [L1]', false],
    ['new, with words after it', '- 2026-12-31 [L12] pump sensor ID', false]
  ])('reads a dated line as a fact, also when its words start like a number: %s', (...given) => {
    const [, line, had] = given
    const old = '- 2026-01-01 Old release steps\n'
    const memory = had ? `${old}${line}\n` : old
    const index = `${old}${line}\n`
    const checked = checkTidyUpDraft(memory, { index, topics: new Map(), replaced: [] })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }
    expect(applyBotMemoryChange(memory, checked.plan.change)).toBe(index)
  })

  it.each([
    ['used twice', '[L3]'],
    ['past the end', '[L99]'],
    ['of a line in a code block', '[L6]'],
    ['with text beside it', '[L2] Weekly report'],
    ['without brackets and with text beside it', 'L2 Weekly report']
  ])('refuses a number %s', (_why, line) => {
    expect(check([pointer, '[L3]', '[L4]'], [line])).toEqual({ refused: TIDY_UP_FAILURES.noDraft })
  })
})
