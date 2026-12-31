import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyBotMemoryChange } from '#shared/bot-memory-lines'
import { TIDY_UP_FAILURES } from './bot-memory-tidy-up'
import { applyTidyUpDraft } from './bot-memory-tidy-up-apply'
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at)

async function tidy(
  memory: string,
  index: string,
  reply = `BEGIN MEMORY.md\n${index}END MEMORY.md`,
  /** The file as it is once the run replied. */
  live = memory
) {
  let file = live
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

it('refuses an over-limit draft that replaces a fact, so its correction is never cut', async () => {
  const kept = range(0, 9)
    .map((n) => `- 2026-01-01 fact ${n}\n`)
    .join('')
  const old = '- 2026-01-01 Deploy day is Friday\n'
  const added = range(0, 10)
    .map((n) => `- 2026-11-22 learned ${n}\n`)
    .join('')
  const { outcome, file } = await tidy(
    kept + old,
    '',
    `BEGIN MEMORY.md\n${added}${kept}- 2026-11-22 Deploy day is Tuesday\nEND MEMORY.md\nBEGIN REPLACED\n${old}END REPLACED`
  )
  expect(outcome).toEqual({ error: TIDY_UP_FAILURES.tooManyAdded, alerted: false })
  expect(file).toBe(kept + old)
})

it('keeps the first copy of a new fact when the draft repeats it past the nightly limit', async () => {
  const facts = range(0, 8).map((n) => `- 2026-11-22 learned ${n}\n`)
  const { outcome, file } = await tidy('', `${facts.join('')}${facts[0]}`)
  expect(outcome).toMatchObject({ moreToAdd: true })
  expect(file.trimEnd()).toBe(facts.slice(0, 6).join('').trimEnd())
})

it.each([
  '`MEMORY.md unchanged`',
  '**MEMORY.md unchanged**',
  '_MEMORY.md unchanged_',
  '`MEMORY.md` unchanged',
  '> "MEMORY.md unchanged."',
  '- MEMORY.md unchanged',
  '```text\nMEMORY.md unchanged\n```'
])('reads the decorated no-change reply %j as nothing to change', async (reply) => {
  const memory = '- 2026-11-22 Existing fact\n'
  const { outcome, file } = await tidy(memory, '', reply)
  expect(outcome).toEqual({ learned: [], replaced: [], filed: [], moved: 0, merged: 0 })
  expect(file).toBe(memory)
})

it.each([
  ['**BEGIN MEMORY.md**', '**END MEMORY.md**'],
  ['`BEGIN MEMORY.md`', '`END MEMORY.md`'],
  ['_BEGIN MEMORY.md_', '_END MEMORY.md_'],
  ['BEGIN `MEMORY.md`', 'END `MEMORY.md`'],
  ['**BEGIN** **MEMORY.md**', 'END MEMORY.md']
])('reads a draft between the decorated markers %j and %j', async (begin, end) => {
  const fact = '- 2026-11-22 Owner prefers pnpm\n'
  const { outcome, file } = await tidy('', '', `${begin}\n${fact}${end}`)
  expect(outcome).toMatchObject({ learned: ['Owner prefers pnpm'] })
  expect(file).toBe(fact)
})

it('files the lines of a topic block whose name is decorated', async () => {
  const step = '- 2026-01-01 Tag before publishing\n'
  const pointer = '- 2026-11-22 Release steps: memory/release.md\n'
  const { outcome, files } = await tidy(
    step,
    '',
    `BEGIN MEMORY.md\n${pointer}END MEMORY.md\nBEGIN \`memory/release.md\`\n${step}END \`memory/release.md\``
  )
  expect(outcome).toMatchObject({ filed: [{ topic: 'release', count: 1 }], moved: 0 })
  expect([...files]).toEqual([[join('/home', 'memory', 'release.md'), `# release\n${step}`]])
})

describe('a line the owner undated', () => {
  const dated = '- 2026-01-01 Deploy on Friday\n'
  const undated = '- Deploy on Friday\n'
  const other = '- 2026-01-02 Other fact\n'

  it('stays beside its dated copy', async () => {
    const { file } = await tidy(dated, dated, undefined, undated + dated)
    expect(file).toBe(undated + dated)
  })

  it('stays when the run was about to move it', async () => {
    const { outcome, file, files } = await tidy(dated + other, other, undefined, undated + other)
    expect(outcome).toEqual({ error: TIDY_UP_FAILURES.changed, alerted: false })
    expect([file, files.size]).toEqual([undated + other, 0])
  })
})

it('writes nothing from a reply cut off inside a block', async () => {
  const memory = '- 2026-01-01 Tag before publishing\n- 2026-01-02 Other fact\n'
  const { outcome, file, files } = await tidy(
    memory,
    '',
    'BEGIN MEMORY.md\n- 2026-01-02 Other fact\nEND MEMORY.md\nBEGIN memory/release.md\n- 2026-01-01 Tag'
  )
  expect(outcome).toEqual({ error: TIDY_UP_FAILURES.noDraft, alerted: false })
  expect([file, files.size]).toEqual([memory, 0])
})

it('keeps where a replaced line came from', async () => {
  const { files } = await tidy(
    '- 2026-01-01 Deploy day is Friday · from: Slack, Dana\n',
    '',
    'BEGIN MEMORY.md\n- 2026-11-22 Deploy day is Tuesday\nEND MEMORY.md\nBEGIN REPLACED\n[L1]\nEND REPLACED'
  )
  expect([...files.values()]).toEqual([
    '# Archive\n- 2026-01-01 ~~Deploy day is Friday~~ · from: Slack, Dana · replaced 2026-11-22\n'
  ])
})
