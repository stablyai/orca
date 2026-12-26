import { describe, expect, it } from 'vitest'
import { applyBotMemoryChange } from '../../../shared/bot-memory-lines'
import { botRunFailure } from '../runs/bot-run-failure-code'
import { TIDY_UP_FAILURES } from './bot-memory-tidy-up'
import { applyTidyUpDraft, applyTidyUpOps } from './bot-memory-tidy-up-apply'
import { checkTidyUpDraft, tidyUpChangeFor, tidyUpDraft } from './bot-memory-tidy-up-draft'
import { memorySnapshot } from './bot-memory-ops'
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at)

const EN_SOURCE_FACT = '- 2026-12-01 Deploy on Friday · from: Slack, Dana'
const ZH_SOURCE_FACT = '- 2026-12-02 发布窗口在周五 · from: 飞书, 张三'
const EMOJI_FACT = '- 2026-12-03 Ship 🚀 release 👨‍👩‍👧‍👦 🇨🇳'
const POINTER_EN = '- 2026-12-26 Deploy: memory/deploy.md'
// Exact UTF-8 byte lengths (including " · from: " source marks and trailing LF):
// EN_SOURCE_FACT: 51, ZH_SOURCE_FACT: 59, EMOJI_FACT: 66, POINTER_EN: 38, POINTER_ZH: 45.
const MIXED_MEMORY = `${EN_SOURCE_FACT}\n${ZH_SOURCE_FACT}\n${EMOJI_FACT}\n` // 176 UTF-8 bytes

async function tidy(
  memory: string,
  index: string,
  reply = `BEGIN MEMORY.md\n${index}END MEMORY.md`,
  options: {
    budgetBytes?: number | null
    topics?: Map<string, string[]>
    replaced?: string[]
    liveMemory?: string
  } = {}
) {
  let file = options.liveMemory ?? memory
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
  const fullReply =
    options.topics || options.replaced
      ? [
          reply.trimEnd(),
          ...[...(options.topics ?? [])].flatMap(([topic, lines]) => [
            `BEGIN memory/${topic}.md`,
            ...lines,
            `END memory/${topic}.md`
          ]),
          ...(options.replaced && options.replaced.length > 0
            ? ['BEGIN REPLACED', ...options.replaced, 'END REPLACED']
            : [])
        ].join('\n')
      : reply
  const outcome = await applyTidyUpDraft(deps, {
    botId: 'b',
    folder: '/home',
    memory,
    reply: fullReply,
    today: '2026-11-22',
    ...(options.budgetBytes !== undefined ? { budgetBytes: options.budgetBytes } : {})
  })
  return { outcome, file, files }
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

describe('nightly memory tidy-up with optional UTF-8 byte budget', () => {
  it('refuses growth past the UTF-8 byte budget without modifying MEMORY.md, while leaving unset budgets unrestricted', async () => {
    const extra = `${MIXED_MEMORY}- 2026-11-22 a\n`
    const unset = await tidy(MIXED_MEMORY, extra)
    expect(unset.file).toBe(extra)

    const over = await tidy(MIXED_MEMORY, extra, undefined, { budgetBytes: 176 })
    expect('error' in over.outcome).toBe(true)
    if ('error' in over.outcome) {
      expect(botRunFailure(over.outcome.error)).toEqual({
        code: 'tidyUpOverBudget',
        params: { max: '176' }
      })
    }
    expect(over.file).toBe(MIXED_MEMORY)

    const zhOnly = `${ZH_SOURCE_FACT}\n` // 59 UTF-8 bytes
    const zhOver = await tidy(zhOnly, `${zhOnly}- 2026-11-22 a\n`, undefined, { budgetBytes: 59 })
    expect('error' in zhOver.outcome).toBe(true)
    expect(zhOver.file).toBe(zhOnly)
  })

  it('treats over-budget unchanged and shrinking runs as success so low budgets never turn off tidy-up', async () => {
    const unchanged = await tidy(MIXED_MEMORY, MIXED_MEMORY, 'MEMORY.md unchanged', {
      budgetBytes: 40
    })
    expect(unchanged.outcome).toEqual({ learned: [], replaced: [], filed: [], moved: 0, merged: 0 })
    expect(unchanged.file).toBe(MIXED_MEMORY)

    const undatedOnly = '- Keep this undated owner rule intact\n'
    const undatedDraft = await tidy(undatedOnly, '', undefined, { budgetBytes: 10 })
    expect('error' in undatedDraft.outcome).toBe(false)
    expect(undatedDraft.file).toBe(undatedOnly)

    const partialIndex = `${POINTER_EN}\n${ZH_SOURCE_FACT}\n${EMOJI_FACT}\n` // 163 UTF-8 bytes
    const partial = await tidy(MIXED_MEMORY, partialIndex, undefined, {
      budgetBytes: 160,
      topics: new Map([['details', ['# Details', EN_SOURCE_FACT]]])
    })
    expect(partial.outcome).toEqual({
      learned: [],
      replaced: [],
      filed: [{ topic: 'details', count: 1 }],
      moved: 0,
      merged: 0
    })
    expect(partial.file).toBe(partialIndex)
    expect(partial.files.get('/home/memory/details.md')).toBe(`# Details\n${EN_SOURCE_FACT}\n`)
  })

  it('rechecks the live file inside tidyUpChangeFor so concurrent writes cannot grow past budget', async () => {
    const before = `${EN_SOURCE_FACT}\n`
    const draftReply = `BEGIN MEMORY.md\n${POINTER_EN}\n${EN_SOURCE_FACT}\nEND MEMORY.md\nBEGIN memory/details.md\n# Details\n${EN_SOURCE_FACT}\nEND memory/details.md`
    const checked = checkTidyUpDraft(before, tidyUpDraft(draftReply)!, 92)
    expect('plan' in checked).toBe(true)
    if ('plan' in checked) {
      const live = `${ZH_SOURCE_FACT}\n${before}` // 59 + 51 = 110B; result would be 148B > 92B.
      expect(() => tidyUpChangeFor(checked.plan, live, 92)).toThrow()
    }

    const applied = await tidy(before, `${POINTER_EN}\n${EN_SOURCE_FACT}\n`, draftReply, {
      budgetBytes: 92,
      liveMemory: `${ZH_SOURCE_FACT}\n${before}`
    })
    expect('error' in applied.outcome).toBe(true)
    expect(applied.file).toBe(`${ZH_SOURCE_FACT}\n${before}`)
    expect(applied.files.size).toBe(0)
  })

  it('applies non-growth and verbatim-filing byte-budget semantics to ops tidy-up', async () => {
    const runOps = async (memory: string, reply: string, budgetBytes: number) => {
      let file = memory
      const files = new Map<string, string>()
      const deps: Parameters<typeof applyTidyUpOps>[0] = {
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
      const outcome = await applyTidyUpOps(deps, {
        botId: 'b',
        folder: '/home',
        memory,
        reply,
        today: '2026-11-22',
        migration: null,
        budgetBytes
      })
      return { outcome, file, files }
    }

    const empty = await runOps(MIXED_MEMORY, '[]', 40)
    expect('error' in empty.outcome).toBe(false)
    expect(empty.file).toBe(MIXED_MEMORY)

    const snapshot = memorySnapshot(MIXED_MEMORY)
    const demoted = await runOps(
      MIXED_MEMORY,
      JSON.stringify([
        { op: 'demote', lines: [snapshot[1]!.ref, snapshot[2]!.ref], topic: 'details' }
      ]),
      60
    )
    expect(demoted.outcome).toEqual({
      learned: [],
      replaced: [],
      filed: [{ topic: 'details', count: 2 }],
      moved: 0,
      merged: 0,
      skipped: []
    })
    expect(demoted.file).toBe(`${EN_SOURCE_FACT}\n`)
    expect(demoted.files.get('/home/memory/details.md')).toBe(
      `# details\n${ZH_SOURCE_FACT}\n${EMOJI_FACT}\n`
    )
  })
})
