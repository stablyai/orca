import { describe, expect, it } from 'vitest'
import { applyBotMemoryChange, BOT_MEMORY_INDEX_LINE_CAP } from '../../../shared/bot-memory-lines'
import { TIDY_UP_FAILURES, TIDY_UP_MAX_NEW_FACTS } from './bot-memory-tidy-up'
import { applyTidyUpDraft } from './bot-memory-tidy-up-apply'
import { checkTidyUpDraft } from './bot-memory-tidy-up-draft'

const fact = (n: number): string => `- 2026-01-${String((n % 28) + 1).padStart(2, '0')} fact ${n}`
const memoryOf = (facts: number[]): string => `${facts.map(fact).join('\n')}\n`
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at)

async function tidy(
  memory: string,
  index: string,
  reply = `BEGIN MEMORY.md\n${index}END MEMORY.md`
) {
  let file = memory
  const files = new Map<string, string>()
  const deps: Parameters<typeof applyTidyUpDraft>[0] = {
    memory: {
      change: async (_botId, _folder, _by, make, beforeWrite) => {
        const change = await make(file, null)
        await beforeWrite?.(change)
        file = applyBotMemoryChange(file, change)
        return change
      }
    },
    fs: {
      readText: async (path) => files.get(path) ?? null,
      writeText: async (path, text) => {
        files.set(path, text)
        return true
      },
      replaceText: async (path, _expected, text) => {
        files.set(path, text)
        return true
      },
      makeDirectory: async () => {}
    }
  }
  const outcome = await applyTidyUpDraft(deps, {
    botId: 'b',
    folder: '/home',
    memory,
    reply,
    today: '2026-11-22'
  })
  return { outcome, file }
}

describe('nightly memory tidy-up over the line cap', () => {
  it('refuses an over-cap draft that shrinks only by leaving out undated lines, which stay', async () => {
    const undated = `${range(0, 280)
      .map((n) => `- note ${n}`)
      .join('\n')}\n`
    const { outcome, file } = await tidy(undated, `${undated.split('\n').slice(20).join('\n')}`)
    expect(outcome).toEqual({ error: TIDY_UP_FAILURES.tooLong, alerted: false })
    expect(file).toBe(undated)
  })
})

describe('nightly memory tidy-up that adds more than a night allows', () => {
  const fresh = (n: number): string => `- 2026-11-22 learned fact ${n}`

  it('keeps the first allowed new facts in order instead of refusing the whole draft', async () => {
    const before = memoryOf(range(0, 4))
    const proposed = range(0, 10).map(fresh)
    const { outcome, file } = await tidy(before, `${proposed.join('\n')}\n${before}`)

    expect(outcome).toEqual({
      learned: range(0, TIDY_UP_MAX_NEW_FACTS).map((n) => `learned fact ${n}`),
      replaced: [],
      filed: [],
      moved: 0,
      merged: 0
    })
    expect(file).toBe(`${proposed.slice(0, TIDY_UP_MAX_NEW_FACTS).join('\n')}\n${before}`)
  })

  it('preserves a filed topic pointer even when it appears after excess new facts', () => {
    const before = memoryOf(range(0, 20))
    const pointer = '- 2026-11-22 Older facts: memory/older.md'
    const proposed = range(0, 10).map(fresh)
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${pointer}\n${memoryOf(range(2, 20))}`,
      topics: new Map([['older', ['# Older facts', fact(0), fact(1)]]]),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }

    const { change, topics } = checked.plan
    expect(topics.get('older')).toEqual(['# Older facts', fact(0), fact(1)])
    expect(change.removed).toHaveLength(2)
    expect(change.added.map(({ line }) => line)).toEqual([
      ...proposed.slice(0, 2 + TIDY_UP_MAX_NEW_FACTS - 1),
      pointer
    ])
    const after = applyBotMemoryChange(before, change)
    expect(after).toBe(
      `${proposed.slice(0, 2 + TIDY_UP_MAX_NEW_FACTS - 1).join('\n')}\n${pointer}\n${memoryOf(range(2, 20))}`
    )
  })

  it('allows removed plus the nightly net limit when filing lines into a topic', () => {
    const existingPointer = '- 2026-01-01 Older facts: memory/older.md'
    const before = `${existingPointer}\n${memoryOf(range(0, 20))}`
    const proposed = range(0, 11).map(fresh)
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${existingPointer}\n${memoryOf(range(3, 20))}`,
      topics: new Map([['older', [fact(0), fact(1), fact(2)]]]),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }

    expect(checked.plan.change.removed).toHaveLength(3)
    expect(checked.plan.change.added.map(({ line }) => line)).toEqual(
      proposed.slice(0, 3 + TIDY_UP_MAX_NEW_FACTS)
    )
  })

  it('preserves a pointer to an existing topic even when it appears after excess new facts', () => {
    const before = memoryOf(range(0, 4))
    const pointer = '- 2026-11-22 Release steps: memory/release.md'
    const proposed = range(0, 10).map(fresh)
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${pointer}\n${before}`,
      topics: new Map(),
      replaced: []
    })
    if ('refused' in checked) {
      throw new Error(checked.refused)
    }

    expect(checked.plan.change.added.map(({ line }) => line)).toEqual([
      ...proposed.slice(0, TIDY_UP_MAX_NEW_FACTS - 1),
      pointer
    ])
  })

  it('refuses an over-limit draft that replaces an existing fact instead of dropping the correction', () => {
    const oldFact = '- 2026-01-01 Deploy day is Friday'
    const before = `${oldFact}\n${memoryOf(range(1, 20))}`
    const proposed = range(0, 10).map(fresh)
    const correction = '- 2026-11-22 Deploy day is Tuesday'
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${memoryOf(range(1, 20))}${correction}\n`,
      topics: new Map(),
      replaced: [oldFact]
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooManyAdded })
  })

  it('refuses an over-limit draft that rewords an existing topic pointer', () => {
    const oldPointer = '- 2026-01-01 Release notes: memory/release.md'
    const before = `${oldPointer}\n${memoryOf(range(1, 20))}`
    const proposed = range(0, 10).map(fresh)
    const reworded = '- 2026-11-22 Release steps and lessons: memory/release.md'
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${memoryOf(range(1, 20))}${reworded}\n`,
      topics: new Map(),
      replaced: []
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooManyAdded })
  })

  it('refuses an over-limit draft that merges existing lines', () => {
    const before = memoryOf(range(0, 20))
    const proposed = range(0, 10).map(fresh)
    const merged = '- 2026-01-01 facts 0 and 1 combined'
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${memoryOf(range(2, 20))}${merged}\n`,
      topics: new Map(),
      replaced: []
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooManyAdded })
  })

  it('refuses an over-limit draft that archives a line without filing it', () => {
    const before = memoryOf(range(0, 20))
    const proposed = range(0, 10).map(fresh)
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${memoryOf(range(1, 20))}`,
      topics: new Map(),
      replaced: []
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooManyAdded })
  })

  it('refuses an over-limit draft when distinct topic pointers alone exceed the nightly cap', () => {
    const before = memoryOf(range(0, 20))
    const topicNames = range(1, TIDY_UP_MAX_NEW_FACTS + 3).map((n) => `topic-${n}`)
    const pointers = topicNames.map((name) => `- 2026-11-22 Notes for ${name}: memory/${name}.md`)
    const checked = checkTidyUpDraft(before, {
      index: `${pointers.join('\n')}\n${memoryOf(range(1, 20))}`,
      topics: new Map(topicNames.map((name) => [name, [`# ${name}`, fact(0)]])),
      replaced: []
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooManyAdded })
  })

  it('still refuses a draft whose trimmed additions push MEMORY.md past the line cap', () => {
    const before = memoryOf(range(0, BOT_MEMORY_INDEX_LINE_CAP))
    const proposed = range(0, 10).map(fresh)
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${before}`,
      topics: new Map(),
      replaced: []
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooLong })
  })

  it('still refuses a draft that archives more than a fifth of MEMORY.md', () => {
    const before = memoryOf(range(0, 20))
    const proposed = range(0, 10).map(fresh)
    const checked = checkTidyUpDraft(before, {
      index: `${proposed.join('\n')}\n${memoryOf(range(5, 20))}`,
      topics: new Map(),
      replaced: []
    })

    expect(checked).toEqual({ refused: TIDY_UP_FAILURES.tooManyRemoved })
  })
})
