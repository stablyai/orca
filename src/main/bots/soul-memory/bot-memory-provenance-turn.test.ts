import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { botMemoryChange, parseBotMemoryFacts } from '#shared/bot-memory-lines'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { writesHomeFile, wroteMemoryFacts } from '../turns/bot-turn-source'
import { asker, bot, edits, said } from './bot-memory-provenance.test-fixture'

const DANA = 'Slack, Dana <https://app.slack.com/client/T1/C1>'
const sources = (text: string) =>
  parseBotMemoryFacts(text).map(({ text: fact, source }) => [fact, source])

const turn = (turnId: string, userItemId: string, at: number) => ({
  kind: 'turn' as const,
  turnId,
  userItemId,
  state: 'completed' as const,
  requestedAt: at,
  completedAt: at + 5
})

describe('where memories came from', () => {
  it('only credits the changed file when a batch also renames a file onto SOUL.md', () => {
    const head = `diff --git a/draft.md b/SOUL.md
--- a/draft.md
+++ b/SOUL.md
diff --git a/MEMORY.md b/MEMORY.md
--- a/MEMORY.md
+++ b/MEMORY.md
@@ -1 +1 @@
-old
+new`
    const diff = {
      kind: 'diff' as const,
      path: '2 files',
      paths: ['draft.md', 'MEMORY.md'],
      patch: { head, byteLength: head.length, digest: '', truncated: false }
    }
    expect(writesHomeFile(diff, '/home/bot', 'SOUL.md')).toBe(false)
    expect(writesHomeFile(diff, '/home/bot', 'MEMORY.md')).toBe(true)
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
    expect(sources(read())).toEqual([['X', DANA]])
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

  // #74213: after a restart, every chat's whole history was named on each line of a rewrite.
  it("names no sender a chat's last turn end before the restart already read", async () => {
    const { conversation, forget, read, write } = bot(
      '- kept · from: Webhook GitHub\n- old · from: Webhook GitHub\n'
    )
    for (const name of ['A', 'B']) {
      conversation(`idle-${name}`, false, [said('run', { memorySource: `Automation ${name}` })], {
        readThrough: 'epoch:1'
      })
    }
    const earlier = [said('earlier', asker('Dana')), turn('c1', 'chat-0', 20)]
    const chat = conversation('chat', false, earlier, { readThrough: 'epoch:2' })
    await chat.started()
    await forget('old', 'chat')
    write('- kept\n- old\n- new\n')
    await chat.ended(said('tidy your memory'), edits('- new'), turn('c2', 'chat-2', 100))
    expect(sources(read())).toEqual([
      ['kept', 'Webhook GitHub'],
      ['old', null],
      ['new', null]
    ])
  })

  it.each([
    ['only senders after the saved position', 'epoch:1', DANA],
    ['every sender when the position is from another journal', 'other:2', `Automation A; ${DANA}`],
    ['every sender when the position is malformed', 'epoch', `Automation A; ${DANA}`]
  ])('names %s', async (_name, readThrough, source) => {
    const { conversation, read, write } = bot('- a\n')
    const earlier = [
      said('earlier', { memorySource: 'Automation A' }),
      said('remember X', asker('Dana'))
    ]
    const chat = conversation('chat', false, earlier, { readThrough })
    await chat.started()
    write('- a\n- X\n')
    await chat.ended(said('go on'), edits('- X'), turn('c1', 'chat-2', 100))
    expect(sources(read())).toEqual([
      ['a', null],
      ['X', source]
    ])
  })

  it("names a completed turn's sender when no turn end read it before the restart", async () => {
    const earlier = [said('remember X', asker('Dana')), turn('d1', 'dana-0', 20)]
    const woke = bot('- a\n')
    const own = woke.conversation('dana', false, earlier)
    own.woke()
    woke.write('- a\n- X\n')
    await own.ended(edits('- X'), turn('d2', 'no-row', 100))
    expect(sources(woke.read())[1]).toEqual(['X', DANA])

    const background = bot('- a\n')
    background.conversation('dana', false, earlier)
    const chat = background.conversation('chat')
    await chat.started()
    background.write('- a\n- X\n')
    await chat.ended(said('hi'), turn('c1', 'chat-0', 100))
    expect(sources(background.read())[1]).toEqual(['X', DANA])
  })

  it('saves where a turn end read through only once it marked its facts', async () => {
    const { conversation, failReplaces, saved, write } = bot('- a\n')
    const chat = conversation('chat')
    await chat.started()
    write('- a\n- X\n')
    failReplaces(3)
    await chat.ended(said('remember X', asker('Dana')), turn('c1', 'chat-0', 10))
    expect(saved).toEqual([])
    await chat.ended(said('thanks'), turn('c2', 'chat-2', 20))
    expect(saved).toEqual([['chat', 'epoch:4']])
  })

  it('names a chat that ended earlier when its own turn end could not mark its facts', async () => {
    const { conversation, failReplaces, read, write } = bot('- a\n')
    const slack = conversation('slack')
    await slack.started()
    write('- a\n- X\n')
    failReplaces(3)
    await slack.ended(said('remember X', asker('Dana')), edits('- X'), turn('s1', 'slack-0', 10))
    expect(read()).toBe('- a\n- X\n')

    const chat = conversation('chat')
    await chat.started()
    await chat.ended(said('hi'), turn('c1', 'chat-0', 100))
    expect(sources(read())).toEqual([
      ['a', null],
      ['X', DANA]
    ])
  })

  it('keeps a new leading-pipe fact distinct from a pipe-dated fact across turn-end tagging and forget', async () => {
    const initial = '- 2026-12-29 | old\n- 2026-12-29 ｜ 旧\n'
    const { conversation, forget, history, read, write } = bot(initial)
    const chat = conversation('s1')
    await chat.started()
    write(`${initial}- 2026-12-30 | | old\n- 2026-12-30 ｜ ｜ 旧\n`)
    await chat.ended(
      said('remember both', asker('Bob')),
      edits('- 2026-12-30 | | old\n- 2026-12-30 ｜ ｜ 旧'),
      turn('b1', 'bob-0', 10)
    )
    const BOB = 'Slack, Bob <https://app.slack.com/client/T1/C1>'
    expect(sources(read())).toEqual([
      ['old', null],
      ['旧', null],
      ['| old', BOB],
      ['｜ 旧', BOB]
    ])
    const rows = await history()
    expect(rows[0]?.change.added.map(({ line }) => line)).toEqual([
      '- 2026-12-30 - | old · from: Slack, Bob <https://app.slack.com/client/T1/C1>',
      '- 2026-12-30 - ｜ 旧 · from: Slack, Bob <https://app.slack.com/client/T1/C1>'
    ])
    await forget('| old')
    expect(sources(read())).toEqual([
      ['old', null],
      ['旧', null],
      ['｜ 旧', BOB]
    ])
    await forget('｜ 旧')
    expect(sources(read())).toEqual([
      ['old', null],
      ['旧', null]
    ])
  })

  it('keeps a new pipe-dated leading-hyphen fact distinct from the bare fact across turn-end tagging and forget', async () => {
    const initial = '- 2026-12-29 20°C\n'
    const { conversation, forget, history, read, write } = bot(initial)
    const chat = conversation('s1')
    await chat.started()
    write(`${initial}- 2026-12-30 | - 20°C\n- 2026-12-30 ｜ : 20°C\n`)
    await chat.ended(
      said('remember readings', asker('Bob')),
      edits('- 2026-12-30 | - 20°C\n- 2026-12-30 ｜ : 20°C'),
      turn('b2', 'bob-1', 20)
    )
    const BOB = 'Slack, Bob <https://app.slack.com/client/T1/C1>'
    expect(sources(read())).toEqual([
      ['20°C', null],
      ['- 20°C', BOB],
      [': 20°C', BOB]
    ])
    const rows = await history()
    expect(rows[0]?.change.added.map(({ line }) => line)).toEqual([
      '- 2026-12-30 - - 20°C · from: Slack, Bob <https://app.slack.com/client/T1/C1>',
      '- 2026-12-30 - : 20°C · from: Slack, Bob <https://app.slack.com/client/T1/C1>'
    ])
    await forget('- 20°C')
    expect(sources(read())).toEqual([
      ['20°C', null],
      [': 20°C', BOB]
    ])
    await forget(': 20°C')
    expect(sources(read())).toEqual([['20°C', null]])
  })

  it('round-trips bare hyphen and colon facts added after pipes with Bob provenance', async () => {
    const { conversation, read, write } = bot('')
    const chat = conversation('s1')
    await chat.started()
    write('- 2026-12-30 | -\n- 2026-12-30 | :\n- 2026-12-30 ｜ -\n- 2026-12-30 ｜ :\n')
    await chat.ended(
      said('remember marks', asker('Bob')),
      edits('- 2026-12-30 | -\n- 2026-12-30 | :\n- 2026-12-30 ｜ -\n- 2026-12-30 ｜ :'),
      turn('b3', 'bob-2', 30)
    )
    const BOB = 'Slack, Bob <https://app.slack.com/client/T1/C1>'
    expect(parseBotMemoryFacts(read())).toEqual([
      { line: 0, date: '2026-12-30', text: '-', source: BOB },
      { line: 1, date: '2026-12-30', text: ':', source: BOB },
      { line: 2, date: '2026-12-30', text: '-', source: BOB },
      { line: 3, date: '2026-12-30', text: ':', source: BOB }
    ])
  })

  it('resolves forget jointly across file and record, refuses cross-snapshot ambiguity, and keeps retries safe', async () => {
    for (const sep of ['|', '｜']) {
      const preEnd = bot('- 2026-12-29 20°C\n')
      await preEnd.conversation('s1').started()
      preEnd.write(`- 2026-12-29 20°C\n- 2026-12-30 ${sep} - 20°C\n`)
      expect(await preEnd.forget('- 20°C')).toBe(true)
      expect(preEnd.read()).toBe('- 2026-12-29 20°C\n')
      // Retrying once `- 20°C` is gone never falls back to deleting `- 2026-12-29 20°C`.
      expect(await preEnd.forget('- 20°C')).toBe(false)
      expect(preEnd.read()).toBe('- 2026-12-29 20°C\n')

      const ambiguous = bot('- 20°C\n')
      await ambiguous.conversation('s1').started()
      ambiguous.write(`- 2026-12-30 ${sep} - 20°C\n`)
      expect(await ambiguous.forget('- 20°C')).toBe(false)
      expect(ambiguous.read()).toBe(`- 2026-12-30 ${sep} - 20°C\n`)

      for (const otherForm of ['20°C\n', '* 20°C\n']) {
        const retryDiffBullet = bot(otherForm)
        await retryDiffBullet.conversation('s1').started()
        retryDiffBullet.write(`${otherForm}- 2026-12-29 20°C\n- 2026-12-30 ${sep} - 20°C\n`)
        expect(await retryDiffBullet.forget('- 20°C')).toBe(true)
        expect(retryDiffBullet.read()).toBe(`${otherForm}- 2026-12-29 20°C\n`)
        expect(await retryDiffBullet.forget('- 20°C')).toBe(false)
        expect(retryDiffBullet.read()).toBe(`${otherForm}- 2026-12-29 20°C\n`)
      }

      const racing = bot('- 2026-12-29 20°C\n')
      await racing.conversation('s1').started()
      racing.write(`- 2026-12-29 20°C\n- 2026-12-30 ${sep} - 20°C\n`)
      let swapped = false
      racing.onReplace(() => {
        if (!swapped) {
          swapped = true
          racing.write('- 2026-12-29 20°C\n- 20°C\n')
        }
      })
      expect(await racing.forget('- 20°C')).toBe(false)
      expect(racing.read()).toBe('- 2026-12-29 20°C\n- 20°C\n')
    }

    const recordOnly = bot('- 2026-12-29 foo\n')
    await recordOnly.conversation('s1').started()
    recordOnly.write('')
    expect(await recordOnly.forget('foo')).toBe(true)
  })
})
