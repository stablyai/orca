import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBotMemoryRecord } from './bot-memory-record'
import { TIDY_UP_FAILURES } from './bot-memory-tidy-up'
import { applyTidyUpDraft } from './bot-memory-tidy-up-apply'
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at)

async function tidy(
  memory: string,
  index: string,
  reply = `BEGIN MEMORY.md\n${index}END MEMORY.md`,
  /** The file as it is once the run replied. */
  live = memory,
  topics: [string, string][] = []
) {
  const memoryPath = join('/home', 'MEMORY.md')
  const all = new Map([[memoryPath, live], ...topics])
  const fs = {
    readText: async (path: string) => all.get(path) ?? null,
    fileMissing: async (path: string) => !all.has(path),
    writeText: async (path: string, text: string) => {
      all.set(path, text)
      return true
    },
    replaceText: async (path: string, _expected: string, text: string) => {
      all.set(path, text)
      return true
    },
    makeDirectory: async () => {}
  }
  const deps = { memory: createBotMemoryRecord(fs), fs }
  const outcome = await applyTidyUpDraft(deps, {
    botId: 'b',
    folder: '/home',
    memory,
    reply,
    today: '2026-11-22'
  })
  const file = all.get(memoryPath) ?? ''
  all.delete(memoryPath)
  return { outcome, file, files: all }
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

it.each([
  ['Deploy day is Friday', 'Slack, Dana'],
  ['2026', '2026 plan']
])('strikes only the words of the replaced line %j and keeps its source', async (fact, source) => {
  const { files } = await tidy(
    `- 2026-01-01 ${fact} · from: ${source}\n`,
    '',
    'BEGIN MEMORY.md\n- 2026-11-22 Deploy day is Tuesday\nEND MEMORY.md\nBEGIN REPLACED\n[L1]\nEND REPLACED'
  )
  expect([...files.values()]).toEqual([
    `# Archive\n- 2026-01-01 ~~${fact}~~ · from: ${source} · replaced 2026-11-22\n`
  ])
})

describe('lines with the same words, which are one fact', () => {
  const a = '- 2026-01-01 Deploy Friday · from: A\n'
  const b = '- 2026-02-01 Deploy Friday · from: B\n'
  const other = '- 2026-01-02 Other fact\n'
  const pointer = '- 2026-11-22 Details: memory/release.md\n'
  const index = (text: string) => `BEGIN MEMORY.md\n${text}END MEMORY.md\n`
  const topic = (text: string) => `BEGIN memory/release.md\n${text}END memory/release.md\n`

  const release = join('/home', 'memory', 'release.md')

  it('all move when all are filed, each with its own date and source, so the pointer is right', async () => {
    const { outcome, file, files } = await tidy(
      a + b + other,
      '',
      index(`[L3]\n${pointer}`) + topic('# Release\n[L1]\n[L2]\n')
    )
    expect(outcome).toMatchObject({ filed: [{ topic: 'release', count: 2 }], moved: 0 })
    expect(file.split('\n').toSorted()).toEqual(`${other}${pointer}`.split('\n').toSorted())
    expect([...files]).toEqual([[release, `# Release\n${a}${b}`]])
  })

  it.each([
    ['one kept, one filed', index('[L2]\n[L3]\n') + topic('[L1]\n')],
    ['one filed, one left out', index('[L3]\n') + topic('# Release\n[L1]\n')],
    ['kept and filed', index('[L1]\n[L2]\n[L3]\n') + topic(other)],
    ['one kept, one left out', index('[L1]\n[L3]\n')]
  ])('all stay as they are: %s', async (_case, reply) => {
    const { outcome, file, files } = await tidy(a + b + other, '', reply)
    expect(outcome).not.toHaveProperty('error')
    expect(file).toBe(a + b + other)
    expect(files.size).toBe(0)
  })

  it('all stay when the nightly limit leaves room for only some', async () => {
    const facts = range(0, 20).map((n) => `- 2026-01-03 fact ${n}\n`)
    const { file, files } = await tidy(
      a + facts.join('') + b,
      '',
      index(pointer) + topic([a, ...facts, b].join(''))
    )
    expect(file).toContain(a)
    expect(file).toContain(b.trimEnd())
    expect(files.get(release)).not.toContain('Deploy Friday')
  })

  it('are archived whole, each with its own source, when all are left out', async () => {
    const rest = range(0, 8)
      .map((n) => `- 2026-01-03 fact ${n}\n`)
      .join('')
    const { file, files } = await tidy(a + b + rest, rest)
    expect(file).toBe(rest)
    expect([...files.values()]).toEqual([
      `# Archive\n${a.trimEnd()} · moved 2026-11-22\n${b.trimEnd()} · moved 2026-11-22\n`
    ])
  })

  it('keeps a dated copy the owner added during the run', async () => {
    const kept = await tidy(a + other, '', index('[L1]\n[L2]\n'), a + b + other)
    expect(kept.file).toBe(a + b + other)
    const filed = await tidy(
      a + other,
      '',
      index(`[L2]\n${pointer}`) + topic('[L1]\n'),
      a + b + other
    )
    expect(filed.outcome).toEqual({ error: TIDY_UP_FAILURES.changed, alerted: false })
    expect([filed.file, filed.files.size]).toEqual([a + b + other, 0])
  })
})

describe('a draft that names a topic file', () => {
  const old = '- 2026-01-01 Old steps: memory/gone.md\n'
  const fact = '- 2026-01-02 Other fact\n'
  const added = (text: string) =>
    `BEGIN MEMORY.md\n${old}${fact}- 2026-11-22 ${text}\nEND MEMORY.md\n`

  it.each([
    'Two reviewers: memory/release.md',
    'memory/release.md | Two reviewers',
    'Steps: memory/build.md, memory/release.md'
  ])('is refused, and nothing is written, when the file will not be there: %s', async (line) => {
    const build: [string, string][] = [[join('/home', 'memory', 'build.md'), '# Build\n']]
    const { outcome, file, files } = await tidy(old + fact, '', added(line), undefined, build)
    expect(outcome).toEqual({ error: TIDY_UP_FAILURES.badTopic, alerted: false })
    expect(file).toBe(old + fact)
    expect([...files]).toEqual(build)
  })

  it('is applied when it names the archive, which Orca makes in the same run', async () => {
    const reply = `BEGIN MEMORY.md\n${old}- 2026-11-22 Retired facts: memory/archive.md\nEND MEMORY.md\n`
    const { file, files } = await tidy(old + fact, '', reply)
    expect(file).toContain('- 2026-11-22 Retired facts: memory/archive.md')
    expect(files.get(join('/home', 'memory', 'archive.md'))).toContain('Other fact')
  })

  it.each([
    'Two reviewers',
    'Steps: memory/build.md.',
    'See docs/memory/release.md',
    'See https://example.com/view;memory/release.md'
  ])('is applied beside an old pointer to a missing file: %s', async (line) => {
    const build: [string, string][] = [[join('/home', 'memory', 'build.md'), '# Build\n']]
    const { file } = await tidy(old + fact, '', added(line), undefined, build)
    expect(file).toContain(old + fact)
    expect(file).toContain(`- 2026-11-22 ${line}`)
  })
})
