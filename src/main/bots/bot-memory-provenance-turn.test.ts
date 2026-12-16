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
    await chat.ended(said('[Orca event]', { memorySource: 'Webhook deploys' }), edits('x'))

    expect(read()).toBe(
      '- 2026-10-31 deploys at noon · from: Webhook deploys\n- 2026-10-01 owner fact\n'
    )
    expect(notes).toEqual(['s1: Memory updated · 1 added'])
  })

  it('queued turns that end together share their outside sources, so none is lost', async () => {
    const { conversation, read, write } = bot('')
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
    expect(sources(read()).map(([, source]) => source)).toEqual([
      'Slack, Dana + Bob <https://app.slack.com/client/T1/C1>',
      'Slack, Dana + Bob <https://app.slack.com/client/T1/C1>',
      'Slack, Dana + Bob <https://app.slack.com/client/T1/C1>'
    ])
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
    await chat.ended(said('a', asker('Bob')), edits('x'))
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
    expect(sources(read()).map(([fact]) => fact)).toEqual(['an owner save', 'a fact'])
    expect(parseBotMemoryFacts(read())[1]?.source).toBe(DANA)
  })

  it('when every guarded write loses, the next turn end tags what was missed', async () => {
    const { conversation, read, write, failReplaces } = bot('')
    const chat = conversation('s1')
    write('- a fact\n')
    failReplaces(3)
    await chat.ended(said('a', asker('Dana')), edits('- a fact'))
    expect(read()).toBe('- a fact\n')
    await chat.ended(said('thanks'))
    expect(sources(read())).toEqual([['a fact', DANA]])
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
  const turn = (
    turnId: string,
    state: 'running' | 'completed',
    requestedAt?: number,
    completedAt?: number
  ) => ({
    kind: 'turn' as const,
    turnId,
    state,
    ...(requestedAt !== undefined ? { requestedAt } : {}),
    ...(completedAt !== undefined ? { completedAt } : {})
  })
  const pair = async (initial: string, aName = 'first', bName = 'second') => {
    const state = bot(initial)
    const [a, b] = [state.conversation(aName), state.conversation(bName)]
    await Promise.all([a.started(), b.started()])
    return { ...state, a, b }
  }

  it.each(['message', 'read'])(
    'credits the running Slack writer when a %s finishes first',
    async (mode) => {
      const { a: chat, b: slack, history, read, write } = await pair('', 'chat', 'slack')
      slack.running([said('a', asker('Dana')), turn('t3', 'running'), edits('- X')])
      write('- X\n')
      const extra = mode === 'read' ? [tool('Read', { file_path: 'notes.md' })] : []
      await chat.ended(said('hi'), turn('t2', 'completed'), ...extra)
      expect(sources(read())).toEqual([['X', DANA]])
      expect(await authors(history)).toEqual([{ kind: 'chat', sessionId: 'slack', source: DANA }])
      await slack.ended()
      expect(await slack.started()).toBeNull()
      expect(await chat.started()).toContain('X')
    }
  )

  it('leaves mixed edits unnamed and tells both chats about the other fact', async () => {
    const { a: first, b: second, history, write } = await pair('')
    first.running([turn('t2', 'running'), edits('- first')])
    write('- first\n- second\n')
    await second.ended(turn('t2', 'completed'), edits('- second'))
    await first.ended()
    expect(await authors(history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
    expect(await first.started()).toContain('- second')
    expect(await second.started()).toContain('- first')
  })

  it("names no writer when a whole-file Write keeps a running chat's fact", async () => {
    const { a: first, b: second, history, write } = await pair('')
    first.running([turn('t2', 'running'), edits('- first')])
    write('- first\n- second\n')
    // The rewrite lists the kept fact as added too: it shows no before image to tell them apart.
    await second.ended(
      turn('t2', 'completed'),
      tool('Write', { file_path: MEMORY, content: '- first\n- second\n' })
    )
    expect(await authors(history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
  })

  it('credits a running chat that edited MEMORY.md via a diff item (Codex/ACP) and rejects whole-file or truncated diffs', async () => {
    const diff = (head: string, truncated = false) => ({
      kind: 'diff' as const,
      path: MEMORY,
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
    cut.a.running([turn('t1', 'running'), diff('+- x\n', true)])
    cut.write('- x\n')
    await cut.b.ended(turn('t2', 'completed'), edits('- x'))
    expect(await authors(cut.history)).toEqual([{ kind: 'chat', sessionId: '', source: null }])
  })

  it('credits the writer even when it already finished behind the reader, spawned a subagent, or a third chat overlapped', async () => {
    const overlap = await pair('', 'writer', 'reader')
    const idle = overlap.conversation('idle')
    await idle.started()
    overlap.a.running([turn('tw', 'running', 100), edits('- X')])
    overlap.a.runningSubagent('sub-1', turn('sub-t1', 'completed'))
    idle.running([turn('ti', 'completed', undefined, 105), said('ok')])
    overlap.write('- X\n')
    await overlap.b.ended(turn('tr', 'completed', 102, 106), said('hi'))
    expect(await authors(overlap.history)).toEqual([
      { kind: 'chat', sessionId: 'writer', source: null }
    ])
    await overlap.a.ended()
    expect(await overlap.a.started()).toBeNull()

    // Writer completed just before reader's turnEnded ran, with writer's turnEnded still queued behind it.
    const raced = await pair('', 'w', 'r')
    raced.a.running([turn('tw', 'completed', 100, 104), edits('- raced')])
    raced.write('- raced\n')
    await raced.b.ended(turn('tr', 'completed', 101, 103), said('hi'))
    expect(await authors(raced.history)).toEqual([{ kind: 'chat', sessionId: 'w', source: null }])
    await raced.a.ended()
    expect(await raced.a.started()).toBeNull()
  })

  it('keeps external manual user edits unnamed, flags them once, and still trusts later own edits', async () => {
    const { conversation, history, write } = bot('- base\n')
    const solo = conversation('solo')
    await solo.started()
    write('- base\n- ext1\n')
    await solo.ended(said('hello'))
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
    const rows = (...bodies: ReturnType<typeof tool>[]) =>
      bodies.map((body, i) => ({
        itemId: `${i}`,
        revision: 1,
        sequence: i + 1,
        observedAt: 1,
        body
      }))
    const editAt = (file_path: string, new_string = '- win fact', old_string?: string) =>
      tool('Edit', { file_path, new_string, ...(old_string ? { old_string } : {}) })
    const win = editAt('c:/Users/alice/.orca/bots/scout/memory.md')
    expect(writesHomeFile(win, folder, 'MEMORY.md')).toBe(true)
    expect(writesHomeFile(editAt('C:\\Users\\alice\\other\\MEMORY.md'), folder, 'MEMORY.md')).toBe(
      false
    )
    expect(wroteMemoryFacts(rows(win), folder, botMemoryChange('', '- win fact\n'))).toBe(true)
    const retain = tool('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: MEMORY.md\n@@\n-- X\n+- X\n+- Y\n*** End Patch\n'
    })
    expect(wroteMemoryFacts(rows(retain), folder, botMemoryChange('', '- X\n- Y\n'))).toBe(false)
    expect(wroteMemoryFacts(rows(retain), folder, botMemoryChange('- X\n', '- X\n- Y\n'))).toBe(
      true
    )
    const replaced = rows(
      editAt(`${folder}\\MEMORY.md`, '- X'),
      editAt(`${folder}\\MEMORY.md`, '- Y', '- X')
    )
    expect(wroteMemoryFacts(replaced, folder, botMemoryChange('', '- X\n- Y\n'))).toBe(false)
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
