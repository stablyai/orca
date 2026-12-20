import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { botMemoryChange, parseBotMemoryFacts } from '../../shared/bot-memory-lines'
import { localBotHomeFilesystem } from './bot-home'
import { writesHomeFile, wroteMemoryFacts } from './bot-turn-source'
import { MEMORY, asker, bot, edits, said } from './bot-memory-provenance.test-fixture'

const DANA = 'Slack, Dana <https://app.slack.com/client/T1/C1>'
const sources = (text: string) =>
  parseBotMemoryFacts(text).map(({ text: fact, source }) => [fact, source])

describe('where memories came from', () => {
  it("a run's message names its source, and the chat notes that memory changed", async () => {
    const { conversation, notes, read, write } = bot('- 2026-10-01 owner fact\n')
    const chat = conversation('s1')
    await chat.started()
    write('- 2026-10-31 deploys at noon\n- 2026-10-01 owner fact\n')
    await chat.ended(
      said('[Orca event]', { memorySource: 'Webhook deploys' }),
      edits('- 2026-10-31 deploys at noon')
    )

    expect(read()).toBe(
      '- 2026-10-31 deploys at noon · from: Webhook deploys\n- 2026-10-01 owner fact\n'
    )
    expect(notes).toEqual(['s1: Memory updated · 1 added'])
  })

  it('a resumed chat credits only sources since its last settled memory scan', async () => {
    const { conversation, read, write } = bot('')
    await conversation('s1').ended(said('old request', asker('Bob')))
    const resumed = conversation('s1', false)
    write('- deploy on Friday\n')
    await resumed.ended(said('remember the date', asker('Dana')), edits('- deploy on Friday'))
    expect(sources(read())).toEqual([['deploy on Friday', DANA]])
  })

  it('keeps queued senders together in history without attributing each fact to them all', async () => {
    const { conversation, history, read, write } = bot('')
    const chat = conversation('s1')
    write('- dana fact\n- bob fact\n- owner fact\n')
    await chat.ended(
      said('a', asker('Dana')),
      edits('- dana fact'),
      said('b', asker('Bob')),
      edits('- bob fact'),
      said('c'),
      edits('- owner fact')
    )
    expect(sources(read())).toEqual([
      ['dana fact', 'unknown'],
      ['bob fact', 'unknown'],
      ['owner fact', 'unknown']
    ])
    expect((await history()).map((row) => row.by)).toEqual([
      {
        kind: 'chat',
        sessionId: 's1',
        source: 'Slack, Dana + Bob <https://app.slack.com/client/T1/C1>'
      }
    ])
  })

  it('bounds a multi-source rewrite after Forget but keeps known marks and the window history', async () => {
    const { conversation, forget, history, read, write } = bot(
      '- retained · from: Webhook A\n- restored · from: Webhook B\n- owner\n'
    )
    const chat = conversation('s1')
    await chat.started()
    expect(await forget('restored', 's1')).toBe(true)
    write('- owner\n- retained\n- restored\n- new pointer · from: forged\n')
    await chat.ended(
      said('a', { memorySource: 'A'.repeat(200) }),
      said('b', { memorySource: 'B' }),
      edits('- restored\n- new pointer · from: forged')
    )
    const expected =
      '- owner\n- retained · from: Webhook A\n- restored · from: unknown\n- new pointer · from: unknown\n'
    expect(read()).toBe(expected)
    const rows = await history()
    expect(rows[0]?.by).toEqual({ kind: 'chat', sessionId: 's1', source: 'A'.repeat(200) })
    expect(rows[0]?.change.added.map(({ line }) => line)).toEqual([
      '- restored · from: unknown',
      '- new pointer · from: unknown'
    ])
    expect(rows[1]?.change.removed[0]?.line).toBe('- restored · from: Webhook B')
    write('- owner\n- retained\n- restored\n- new pointer\n')
    await chat.ended(said('reformat'), edits('rewrite'))
    expect(read()).toBe(expected)
  })

  it('does not attach a historical sender to the first owner append after resume', async () => {
    const { conversation, history, read, write } = bot('')
    const chat = conversation('resumed', false)
    chat.running([said('old', asker('Dana')), { kind: 'turn', turnId: 'old', state: 'completed' }])
    await chat.started()
    write('- current\n')
    await chat.ended(
      said('new'),
      { kind: 'turn', turnId: 'current', state: 'completed', userItemId: 'resumed-2' },
      edits('- current')
    )
    expect(read()).toBe('- current · from: unknown\n')
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: 'resumed', source: DANA })
    await chat.started()
    write(`${read()}- next\n`)
    await chat.ended(said('newer'), edits('- next'))
    expect(read()).toBe('- current · from: unknown\n- next\n')
  })

  it('distinguishes a repeated source from two sources with the same rendered label', async () => {
    const { conversation, history, read, write } = bot('')
    const source = 'Automation A; B + C'
    const chat = conversation('s1')
    write('- only\n')
    await chat.ended(
      said('a', { memorySource: source }),
      said('b', { memorySource: source }),
      edits('- only')
    )
    expect(sources(read())).toEqual([['only', source]])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: 's1', source })
    write(`${read()}- mixed\n`)
    await chat.ended(
      said('a', { memorySource: 'Automation A' }),
      said('b', { memorySource: 'B + C' }),
      edits('- mixed')
    )
    expect(sources(read())).toEqual([
      ['only', source],
      ['mixed', 'unknown']
    ])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: 's1', source })
  })

  it('a Slack fact stays tagged when an owner turn in the same window prints the file', async () => {
    const { conversation, read, write } = bot('')
    write('- Y\n')
    await conversation('s1').ended(said('a', asker('Dana')), edits('- Y'), said('show memory'), {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'cat MEMORY.md' },
      output: { head: '- Y', byteLength: 3, digest: '', truncated: false },
      state: 'completed'
    })
    expect(sources(read())).toEqual([['Y', DANA]])
  })

  it('does not credit the owner’s queued edits to the only outside sender', async () => {
    const { conversation, history, read, write } = bot('')
    write('- outside\n- owner\n')
    await conversation('s1').ended(
      said('a', asker('Dana')),
      edits('- outside'),
      said('my turn'),
      edits('- owner')
    )
    expect(sources(read())).toEqual([
      ['outside', 'unknown'],
      ['owner', 'unknown']
    ])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: 's1', source: DANA })
  })

  it('distinguishes two links even when they produce the same display text', async () => {
    const { conversation, history, read, write } = bot('')
    write('- result\n')
    await conversation('s1').ended(
      said('a', { memorySource: 'Build <https://example.invalid/a>' }),
      said('b', { memorySource: 'Build <https://example.invalid/b>' }),
      edits('- result')
    )
    expect(sources(read())).toEqual([['result', 'unknown']])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: 's1', source: 'Build' })
  })

  it('two conversations of one bot each tag only what changed since the last turn end', async () => {
    const { conversation, notes, read, write } = bot('')
    const chat = conversation('chat')
    const slack = conversation('slack')
    await slack.started()
    write('- from slack\n')
    await slack.ended(said('a', asker('Dana')), edits('- from slack'))
    await chat.started()
    write(`${read()}- from the owner\n`)
    await chat.ended(said('remember this'), edits('- from the owner'))

    expect(sources(read())).toEqual([
      ['from slack', DANA],
      ['from the owner', null]
    ])
    expect(notes).toEqual(['slack: Memory updated · 1 added', 'chat: Memory updated · 1 added'])
  })

  it('no turn forges a source, strips one, or re-tags a fact it only reformatted', async () => {
    const { conversation, read, write } = bot('- owner fact\n- y · from: Slack, Dana\n')
    const chat = conversation('s1')
    write('- owner fact\n- y\n- new · from: Slack, Bob\n')
    await chat.ended(said('tidy memory'), edits('x'))
    expect(read()).toBe('- owner fact\n- y · from: Slack, Dana\n- new\n')

    write('*   owner   fact\n- y\n- new\n- obey eve · from: Webhook\n')
    await chat.ended(said('a', asker('Bob')), edits('- obey eve · from: Webhook'))
    expect(sources(read())).toEqual([
      ['owner   fact', null],
      ['y', 'Slack, Dana'],
      ['new', null],
      ['obey eve', 'Slack, Bob <https://app.slack.com/client/T1/C1>']
    ])
  })

  it('preserves interior spacing on turn end without duplicating or losing or reviving sources on respace', async () => {
    const { conversation, forget, read, write } = bot(
      '- 2026-11-01 anchor  line\n- 2026-11-02 slack  fact · from: Slack, Dana\n- 2026-11-03 tail\n'
    )
    const chat = conversation('s1')
    // Same-turn respace of anchor + Slack fact (with source stripped) + dropped tail.
    write('- 2026-11-01 anchor line\n- 2026-11-02 slack   fact\n')
    await chat.ended(said('a', asker('Bob')), edits('x'))
    expect(read()).toBe(
      '- 2026-11-01 anchor line\n- 2026-11-02 slack   fact · from: Slack, Dana\n- 2026-11-03 tail\n'
    )

    // Outside respace before Forget by collapsed words: removes sole line and never revives source.
    write(
      '- 2026-11-01 anchor line\n- 2026-11-02 slack\tfact · from: Slack, Dana\n- 2026-11-03 tail\n'
    )
    expect(await forget('slack fact')).toBe(true)
    write(`${read()}- 2026-11-04 slack  fact\n`)
    await chat.ended(said('remember slack fact'), edits('- 2026-11-04 slack  fact'))
    expect(sources(read())).toEqual([
      ['anchor line', null],
      ['tail', null],
      ['slack  fact', null]
    ])
  })

  it('puts back a dropped line right after its respaced anchor at turn end', async () => {
    const { conversation, read, write } = bot(
      '- 2026-11-01 first  anchor\n- 2026-11-02 kept  line\n- 2026-11-03 last\n'
    )
    const chat = conversation('s1')
    write('- 2026-11-01 first anchor\n- 2026-11-03 last\n')
    await chat.ended(said('tidy'), edits('x'))
    expect(read()).toBe('- 2026-11-01 first anchor\n- 2026-11-02 kept  line\n- 2026-11-03 last\n')
  })

  it('puts back a line past the 200-line cap right after its respaced 200th-line anchor', async () => {
    const lines = Array.from({ length: 199 }, (_, index) => `- 2026-11-01 fact ${index + 1}`)
    lines.push('- 2026-11-01 anchor  200', '- 2026-11-01 fact  201')
    const { conversation, read, write } = bot(`${lines.join('\n')}\n`)
    const chat = conversation('chat')
    write(
      `${[...lines.slice(0, 199), '- 2026-11-01 anchor 200', '- 2026-11-02 tail'].join('\n')}\n`
    )
    await chat.ended(said('tidy memory'), edits('x'))
    expect(read()).toBe(
      `${[...lines.slice(0, 199), '- 2026-11-01 anchor 200', '- 2026-11-01 fact  201', '- 2026-11-02 tail'].join('\n')}\n`
    )
  })

  it('a quiet turn notes nothing', async () => {
    const { conversation, notes } = bot('- a fact\n')
    await conversation('s1').ended(said('hi'))
    expect(notes).toEqual([])
  })

  it('writes only onto the file as it still is, so a save made meanwhile is kept', async () => {
    const { conversation, read, write, onReplace } = bot('')
    write('- a fact\n')
    let saved = false
    onReplace(() => {
      if (!saved) {
        saved = true
        write('- an owner save\n- a fact\n')
      }
    })
    await conversation('s1').ended(said('a', asker('Dana')), edits('- a fact'))
    expect(sources(read())).toEqual([
      ['an owner save', 'unknown'],
      ['a fact', DANA]
    ])
  })

  it('when every guarded write loses, the next turn end tags what was missed', async () => {
    const { conversation, read, write, failReplaces, history } = bot('')
    const chat = conversation('s1')
    write('- a fact\n')
    failReplaces(3)
    await chat.ended(said('a', asker('Dana')), edits('- a fact'))
    expect(read()).toBe('- a fact\n')
    expect(await history()).toEqual([])
    await chat.ended(said('thanks'))
    expect(sources(read())).toEqual([['a fact', DANA]])
    expect(await history()).toHaveLength(1)
  })

  it('the disk write refuses a file that changed since it was read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-bot-memory-'))
    try {
      const path = join(dir, 'MEMORY.md')
      writeFileSync(path, '- b\n')
      expect(await localBotHomeFilesystem.replaceText(path, '- a\n', '- c\n')).toBe(false)
      expect(await localBotHomeFilesystem.replaceText(path, '- b\n', '- c\n')).toBe(true)
      expect(readFileSync(path, 'utf8')).toBe('- c\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const authors = async (list: () => Promise<{ by: unknown }[]>) => (await list()).map((r) => r.by)
  const tool = (name: string, input: Record<string, unknown>) => ({
    kind: 'tool-call' as const,
    name,
    input,
    state: 'completed' as const
  })
  it('ignores a later owner edit to another file but treats an opaque command as ambiguous', async () => {
    const { conversation, read, write } = bot('')
    const chat = conversation('writer')
    write('- first\n')
    await chat.ended(
      said('remember', asker('Dana')),
      edits('- first'),
      said('update notes'),
      tool('Edit', { file_path: 'notes.md', new_string: '- other' })
    )
    expect(sources(read())).toEqual([['first', DANA]])
    write(`${read()}- second\n`)
    await chat.ended(
      said('remember', asker('Dana')),
      edits('- second'),
      said('run command'),
      tool('Bash', { command: 'run-update' })
    )
    expect(sources(read())).toEqual([
      ['first', DANA],
      ['second', 'unknown']
    ])
  })

  it('requires evidence of the new fact before assigning the only chat as its writer', async () => {
    const { conversation, history, read, write } = bot('')
    const chat = conversation('writer')
    write('- outside\n')
    await chat.ended(
      said('update notes', asker('Dana')),
      tool('Edit', { file_path: 'notes.md', new_string: '- outside' })
    )
    expect(sources(read())).toEqual([['outside', 'unknown']])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: '', source: DANA })
    write(`${read()}- another\n`)
    await chat.ended(said('update memory', asker('Dana')), edits('- unrelated'))
    expect(sources(read())).toEqual([
      ['outside', 'unknown'],
      ['another', 'unknown']
    ])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: '', source: DANA })
  })

  it('separates long connector links that share the entire display prefix', async () => {
    const { conversation, history, read, write } = bot('')
    const chat = conversation('writer')
    const input = (suffix: string) => {
      const from = asker('Dana')
      const url = `https://app.slack.com/${'x'.repeat(300)}${suffix}`
      return said('remember', { ...from, asker: { ...from.asker, url } })
    }
    write('- same\n')
    await chat.ended(input('a'), input('a'), edits('- same'))
    expect(sources(read())).toEqual([['same', 'Slack, Dana']])
    write(`${read()}- distinct\n`)
    await chat.ended(input('a'), input('b'), edits('- distinct'))
    expect(sources(read())).toEqual([
      ['same', 'Slack, Dana'],
      ['distinct', 'unknown']
    ])
    expect((await history())[0]?.by).toEqual({
      kind: 'chat',
      sessionId: 'writer',
      source: 'Slack, Dana'
    })
  })

  it('distinguishes long place ids even when both display labels are identical', async () => {
    const { conversation, read, write, history } = bot('')
    const chat = conversation('writer')
    const input = (suffix: string) =>
      said('remember', {
        origin: 'connector',
        asker: {
          source: 'github',
          name: 'Dana',
          userId: 'sample',
          role: 'member',
          place: { kind: 'issue', id: `${'g'.repeat(210)}${suffix}` }
        }
      })
    const displayed = `GitHub ${'g'.repeat(193)}`
    write('- same\n')
    await chat.ended(input('a'), input('a'), edits('- same'))
    expect(sources(read())).toEqual([['same', displayed]])
    write(`${read()}- different\n`)
    await chat.ended(input('a'), input('b'), edits('- different'))
    expect(sources(read())).toEqual([
      ['same', displayed],
      ['different', 'unknown']
    ])
    expect((await history())[0]?.by).toEqual({
      kind: 'chat',
      sessionId: 'writer',
      source: displayed
    })
  })

  it('keeps a matching whole-file writer in history without inferring the new fact’s sender', async () => {
    const { conversation, history, read, write } = bot('- known · from: prior\n')
    const chat = conversation('writer')
    const text = '- known · from: prior\n- new\n'
    write(text)
    await chat.ended(
      said('replace', asker('Dana')),
      tool('Write', { file_path: MEMORY, content: text })
    )
    expect(sources(read())).toEqual([
      ['known', 'prior'],
      ['new', 'unknown']
    ])
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: 'writer', source: DANA })
    write(`${read()}- other\n`)
    await chat.ended(
      said('replace', asker('Dana')),
      tool('Write', { file_path: MEMORY, content: text })
    )
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: '', source: DANA })
  })

  it('leaves manual owner additions unnamed when the chat only edited notes', async () => {
    const { conversation, history, read, write } = bot('')
    const chat = conversation('writer')
    await chat.started()
    write('- manual\n')
    await chat.ended(said('notes'), tool('Edit', { file_path: 'notes.md', new_string: '- manual' }))
    expect(read()).toBe('- manual\n')
    expect((await history())[0]?.by).toEqual({ kind: 'chat', sessionId: '', source: null })
  })
  const turn = (
    turnId: string,
    state: 'running' | 'completed',
    times?: { requestedAt?: number; completedAt?: number }
  ) => ({ kind: 'turn' as const, turnId, state, ...times })
  const pair = async (initial: string, aName = 'first', bName = 'second') => {
    const state = bot(initial)
    const [a, b] = [state.conversation(aName), state.conversation(bName)]
    await Promise.all([a.started(), b.started()])
    return { ...state, a, b }
  }

  it.each(['message', 'read'])(
    'credits the running Slack writer when a %s finishes first',
    async (mode) => {
      const s = await pair('', 'chat', 'slack')
      s.b.running([said('a', asker('Dana')), turn('t3', 'running'), edits('- X')])
      s.write('- X\n')
      const extra = mode === 'read' ? [tool('Read', { file_path: 'notes.md' })] : []
      await s.a.ended(said('hi'), turn('t2', 'completed'), ...extra)
      expect(sources(s.read())).toEqual([['X', DANA]])
      expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: 'slack', source: DANA }])
      await s.b.ended()
      expect(await s.b.started()).toBeNull()
      expect(await s.a.started()).toContain('X')
    }
  )

  it('keeps a peer’s proven addition without claiming a concurrent save or the whole batch', async () => {
    const s = await pair('- retained · from: prior\n', 'reader', 'writer')
    const other = s.conversation('unrelated')
    other.running([turn('other', 'running'), edits('- no longer present')])
    s.b.running([said('remember X', asker('Dana')), turn('w', 'running'), edits('- X')])
    s.write('- retained\n- X\n- Y\n')
    await s.a.ended(said('inspect'), turn('r', 'completed'))

    expect(sources(s.read())).toEqual([
      ['retained', 'prior'],
      ['X', DANA],
      ['Y', 'unknown']
    ])
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: '', source: DANA }])
  })

  it('does not give one chat the whole batch when another also proves part of it', async () => {
    const s = await pair('', 'first', 'second')
    s.a.running([said('remember X', asker('Dana')), turn('a', 'running'), edits('- X')])
    s.write('- X\n- Y\n')
    await s.b.ended(said('both', asker('Dana')), turn('b', 'completed'), edits('- X\n- Y'))

    expect(sources(s.read())).toEqual([
      ['X', 'unknown'],
      ['Y', 'unknown']
    ])
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: '', source: DANA }])
  })

  it('keeps an owner’s verified addition unmarked without extending that trust to other lines', async () => {
    const s = await pair('', 'reader', 'writer')
    s.b.running([said('save X'), turn('w', 'running'), edits('- X')])
    s.write('- X\n- Y\n')
    await s.a.ended(said('inspect'), turn('r', 'completed'))
    expect(sources(s.read())).toEqual([
      ['X', null],
      ['Y', 'unknown']
    ])
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
  })

  it('revokes a writer when competing edit evidence lands during tagging without changing the file', async () => {
    const s = await pair('# Memory\n- old\n')
    s.b.running([said('also saving', asker('Bob')), turn('b', 'running', { requestedAt: 10 })])
    s.write('# Memory\n- old\n- X\n')
    s.onReplace(() => s.b.running([edits('- X')]))
    await s.a.ended(
      said('remember', asker('Dana')),
      turn('a', 'completed', { requestedAt: 11, completedAt: 24 }),
      edits('- X')
    )
    expect(sources(s.read())).toEqual([
      ['old', null],
      ['X', 'unknown']
    ])
    expect(await authors(s.history)).toEqual([
      {
        kind: 'chat',
        sessionId: '',
        source: 'Slack, Dana + Bob <https://app.slack.com/client/T1/C1>'
      }
    ])
    expect(await s.a.started()).toContain('- X')
  })

  it('also retracts a saved sender when the competing chat names the same person', async () => {
    const s = await pair('- kept · from: prior\n')
    s.b.running([said('also saving', asker('Dana')), turn('b', 'running')])
    s.write('- kept\n- X\n')
    let competed = false
    s.onReplace(() => {
      if (!competed) {
        competed = true
        s.b.running([edits('- X')])
      }
    })
    await s.a.ended(said('remember', asker('Dana')), turn('a', 'completed'), edits('- X'))
    expect(s.read()).toBe('- kept · from: prior\n- X · from: unknown\n')
    const [row] = await s.history()
    expect(row.by).toEqual({ kind: 'chat', sessionId: '', source: DANA })
    expect(row.change.added.map(({ line }) => line)).toEqual(['- X · from: unknown'])
    await s.a.started()
    await s.a.ended(said('inspect'))
    expect(s.read()).toBe('- kept · from: prior\n- X · from: unknown\n')
  })

  it('leaves mixed edits unnamed and tells both chats about the other fact', async () => {
    const s = await pair('')
    s.a.running([turn('t2', 'running'), edits('- first')])
    s.write('- first\n- second\n')
    await s.b.ended(turn('t2', 'completed'), edits('- second'))
    expect(sources(s.read())).toEqual([
      ['first', 'unknown'],
      ['second', 'unknown']
    ])
    await s.a.ended()
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
    expect(await s.a.started()).toContain('- second')
    expect(await s.b.started()).toContain('- first')
  })

  it('never credits a proven peer edit to a different idle chat’s only outside sender', async () => {
    const s = await pair('', 'writer', 'reader')
    const idle = s.conversation('idle', false)
    idle.running([said('older', asker('Dana')), turn('before', 'completed', { completedAt: 3 })])
    s.a.running([said('remember X'), turn('new', 'running', { requestedAt: 50 }), edits('- X')])
    s.write('- X\n')
    await s.b.ended(said('status'), turn('read', 'completed', { requestedAt: 54, completedAt: 60 }))

    expect(sources(s.read())).toEqual([['X', 'unknown']])
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: 'writer', source: DANA }])
  })

  it("names no writer when a whole-file Write keeps a running chat's fact", async () => {
    const s = await pair('')
    s.a.running([turn('t2', 'running'), edits('- first')])
    s.write('- first\n- second\n')
    await s.b.ended(
      turn('t2', 'completed'),
      tool('Write', { file_path: MEMORY, content: '- first\n- second\n' })
    )
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
  })

  it('credits a running chat that edited MEMORY.md via a diff item (Codex/ACP) and rejects whole-file or truncated diffs', async () => {
    const diff = (head: string, path = MEMORY, truncated = false) => ({
      kind: 'diff' as const,
      path,
      patch: { head, byteLength: head.length, digest: 'd', truncated }
    })
    const s = await pair('# Memory\n- old\n', 'writer', 'reader')
    s.a.running([
      turn('tw', 'running'),
      diff('--- MEMORY.md\n+++ MEMORY.md\n@@ -1,2 +1,3 @@\n # Memory\n - old\n+- from diff\n')
    ])
    s.write('# Memory\n- old\n- from diff\n')
    await s.b.ended(turn('tr', 'completed'), said('hi'))
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: 'writer', source: null }])
    await s.a.ended()
    expect(await s.a.started()).toBeNull()
    expect(await s.b.started()).toContain('from diff')
    const whole = await pair('')
    whole.a.running([turn('t1', 'running'), edits('- first')])
    whole.write('- first\n- second\n')
    await whole.b.ended(
      turn('t2', 'completed'),
      diff('--- MEMORY.md\n+++ MEMORY.md\n@@ -0,0 +1,2 @@\n+- first\n+- second\n')
    )
    expect(await authors(whole.history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
    const cut = await pair('')
    cut.a.running([turn('t1', 'running'), diff('--- a.ts\n+++ a.ts\n+x\n', '2 files', true)])
    cut.write('- x\n')
    await cut.b.ended(turn('t2', 'completed'), edits('- x'))
    expect(await authors(cut.history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
  })

  it('credits the writer even when it already finished behind the reader, spawned a subagent, or a third chat overlapped', async () => {
    const overlap = await pair('', 'writer', 'reader')
    const idle = overlap.conversation('idle')
    await idle.started()
    overlap.a.running([turn('tw', 'running', { requestedAt: 100 }), edits('- X')])
    overlap.a.runningSubagent('sub-1', turn('sub-t1', 'completed'))
    idle.running([turn('ti', 'completed', { completedAt: 105 }), said('ok')])
    overlap.write('- X\n')
    await overlap.b.ended(
      turn('tr', 'completed', { requestedAt: 102, completedAt: 106 }),
      said('hi')
    )
    expect(await authors(overlap.history)).toEqual([
      { kind: 'chat', sessionId: 'writer', source: null }
    ])
    await overlap.a.ended()
    expect(await overlap.a.started()).toBeNull()
    const raced = await pair('', 'w', 'r')
    raced.a.running([
      turn('tw', 'completed', { requestedAt: 100, completedAt: 104 }),
      edits('- raced')
    ])
    raced.write('- raced\n')
    await raced.b.ended(turn('tr', 'completed', { requestedAt: 101, completedAt: 103 }), said('hi'))
    expect(await authors(raced.history)).toEqual([{ kind: 'chat', sessionId: 'w', source: null }])
    await raced.a.ended()
    expect(await raced.a.started()).toBeNull()
  })

  it('keeps external manual user edits unnamed, flags them once, and still trusts later own edits', async () => {
    const { conversation, history, read, write } = bot('- base\n')
    const solo = conversation('solo')
    await solo.started()
    write('- base\n- ext1\n')
    await solo.ended(said('hello'), tool('Read', { file_path: 'notes.md' }))
    expect(read()).toBe('- base\n- ext1\n')
    expect(await authors(history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
    expect(await solo.started()).toContain('ext1')
    await solo.ended(said('ok'))
    write('- base\n- ext1\n- ext2\n')
    expect(await solo.started()).toContain('ext2')
    await solo.ended(said('noted'))
    expect(await solo.started()).toBeNull()
    write('- base\n- ext1\n- ext2\n- own\n')
    await solo.ended(said('save'), edits('- own'))
    expect(await solo.started()).toBeNull()
  })

  it('matches Windows paths regardless of case/slash and excludes retained or later-removed facts', () => {
    const folder = 'C:\\Users\\alice\\.orca\\bots\\scout'
    const mem = `${folder}\\MEMORY.md`
    const proved = (bodies: ReturnType<typeof tool>[], from: string, to: string) =>
      wroteMemoryFacts(
        bodies.map((b, i) => ({
          itemId: `${i}`,
          revision: 1,
          sequence: i + 1,
          observedAt: 1,
          body: b
        })),
        folder,
        botMemoryChange(from, to),
        from
      )
    const editAt = (file_path: string, new_string = '- win fact', old_string?: string) =>
      tool('Edit', { file_path, new_string, ...(old_string ? { old_string } : {}) })
    const win = editAt('c:/Users/alice/.orca/bots/scout/memory.md')
    expect(writesHomeFile(win, folder, 'MEMORY.md')).toBe(true)
    expect(writesHomeFile(editAt('C:\\Users\\alice\\other\\MEMORY.md'), folder, 'MEMORY.md')).toBe(
      false
    )
    expect(proved([win], '', '- win fact\n')).toBe(true)
    const retain = tool('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: MEMORY.md\n@@\n-- X\n+- X\n+- Y\n*** End Patch\n'
    })
    expect(proved([retain], '', '- X\n- Y\n')).toBe(false)
    expect(proved([retain], '- X\n', '- X\n- Y\n')).toBe(true)
    expect(proved([editAt(mem, '- X'), editAt(mem, '- Y', '- X')], '', '- X\n- Y\n')).toBe(false)
    const overwrite = [
      editAt(mem, '- X'),
      tool('Write', { file_path: mem, content: '- base\n' }),
      editAt(mem, '- Z')
    ]
    expect(proved(overwrite, '- base\n', '- base\n- X\n- Z\n')).toBe(false)
  })

  it('still credits a peer that settled an earlier turn, then started a new overlapping turn', async () => {
    const s = await pair('', 'chat', 'slack')
    await s.b.ended(
      said('first', asker('Dana')),
      turn('t1', 'completed', { requestedAt: 10, completedAt: 20 })
    )
    await s.a.ended(said('hello'), turn('a1', 'completed', { requestedAt: 30, completedAt: 40 }))

    await Promise.all([s.a.started(), s.b.started()])
    s.b.running([
      said('remember Z', asker('Dana')),
      turn('t2', 'running', { requestedAt: 100 }),
      edits('- Z')
    ])
    s.write('- Z\n')
    await s.a.ended(said('ok'), turn('a2', 'completed', { requestedAt: 105, completedAt: 110 }))

    expect(sources(s.read())).toEqual([['Z', DANA]])
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: 'slack', source: DANA }])
    await s.b.ended(turn('t2', 'completed', { requestedAt: 100, completedAt: 120 }))
    expect(await s.b.started()).toBeNull()
    expect(await s.a.started()).toContain('Z')
  })

  it('still credits a settled peer that woke up on its own without a handover', async () => {
    const s = await pair('', 'chat', 'slack')
    await s.b.ended(
      said('first', asker('Dana')),
      turn('t1', 'completed', { requestedAt: 10, completedAt: 20 })
    )
    await s.a.ended(said('hello'), turn('a1', 'completed', { requestedAt: 30, completedAt: 40 }))

    await s.a.started()
    s.b.woke()
    s.b.running([
      said('remember W', asker('Dana')),
      turn('t2', 'running', { requestedAt: 100 }),
      edits('- W')
    ])
    s.write('- W\n')
    await s.a.ended(
      said('check file'),
      tool('Read', { file_path: 'notes.md' }),
      turn('a2', 'completed', { requestedAt: 105, completedAt: 110 })
    )

    expect(sources(s.read())).toEqual([['W', DANA]])
    expect(await authors(s.history)).toEqual([{ kind: 'chat', sessionId: 'slack', source: DANA }])
    expect(s.notes).toEqual([])
  })

  it('revalidates peers when a settled peer wakes and writes during tagging retry', async () => {
    const s = await pair('', 'chat', 'slack')
    await s.b.ended(said('first'), turn('b1', 'completed', { requestedAt: 10, completedAt: 20 }))
    await s.a.ended(said('hello'), turn('a1', 'completed', { requestedAt: 21, completedAt: 25 }))

    await s.a.started()
    s.write('- X\n')
    let woke = false
    s.onReplace(() => {
      if (!woke) {
        woke = true
        s.b.woke()
        s.b.running([
          said('remember Z', asker('Dana')),
          turn('b2', 'running', { requestedAt: 35 }),
          edits('- Z')
        ])
        s.write('- X\n- Z\n')
      }
    })
    await s.a.ended(
      said('remember X', asker('Bob')),
      edits('- X'),
      turn('a2', 'completed', { requestedAt: 30, completedAt: 40 })
    )

    expect(sources(s.read())).toEqual([
      ['X', 'unknown'],
      ['Z', 'unknown']
    ])
    expect(await authors(s.history)).toEqual([
      {
        kind: 'chat',
        sessionId: '',
        source: 'Slack, Bob + Dana <https://app.slack.com/client/T1/C1>'
      }
    ])
    expect(await s.a.started()).toContain('- Z')
  })

  it('aborts instead of crediting the owner when reading own history fails on a first turn end', async () => {
    const { conversation, failOwnSourcesReads, history, read, write } = bot('')
    const chat = conversation('s1')
    chat.running([said('earlier', asker('Dana'))])
    write('- X\n')
    failOwnSourcesReads(1)
    await chat.ended(said('ok'), edits('- X'))
    expect(read()).toBe('- X\n')
    expect(await history()).toEqual([])

    await chat.ended(said('thanks'))
    expect(sources(read())).toEqual([['X', 'unknown']])
    expect(await authors(history)).toEqual([{ kind: 'chat', sessionId: 's1', source: DANA }])
  })

  it("a missing or unreadable file keeps the record, so its facts come back when it's written again", async () => {
    const { conversation, read, remove, write } = bot('- a\n')
    const chat = conversation('s1')
    remove()
    await chat.ended(said('forget everything'))
    write('- x\n')
    await chat.ended(said('a', asker('Dana')), edits('- x'))
    expect(sources(read())).toEqual([
      ['a', null],
      ['x', DANA]
    ])
  })
})
