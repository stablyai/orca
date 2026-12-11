import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { type BotMemoryChange, parseBotMemoryFacts } from '../../shared/bot-memory-lines'
import { botMemorySourcesOf } from '../../shared/bots/bot-memory-source'
import { localBotHomeFilesystem } from './bot-home'
import { botMemoryEditorSave } from './bot-memory-editor-save'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from './bot-turn-context'

const FOLDER = '/home/me/.orca/bots/scout'
const MEMORY = join(FOLDER, 'MEMORY.md')
const SOUL = join(FOLDER, 'SOUL.md')

const said = (
  text: string,
  extra: Pick<AgentJournalMessageItem, 'origin' | 'asker' | 'memorySource'> = {}
): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  ...extra
})
const asker = (name: string) => ({
  origin: 'connector' as const,
  asker: {
    source: 'slack' as const,
    userId: `U-${name}`,
    name,
    role: 'member' as const,
    place: { kind: 'public_channel' as const, id: 'C1' },
    url: 'https://app.slack.com/client/T1/C1'
  }
})
/** The bot writing `line` into MEMORY.md, as its edit shows it. */
const edits = (line: string): AgentJournalItemBody => ({
  kind: 'tool-call',
  name: 'Edit',
  input: { file_path: MEMORY, new_string: line },
  state: 'completed'
})

function bot(memory: string, turnEndWaitMs?: number) {
  const files = new Map([
    [MEMORY, memory],
    [SOUL, 'Be brief.']
  ])
  let beforeReplace = (): void => {}
  let failing = 0
  /** A line another writer adds, and records, while the next MEMORY.md read is under way. */
  let racing: string | null = null
  const fs = {
    readText: async (path: string) => {
      const text = files.get(path) ?? null
      if (path === MEMORY && racing !== null) {
        files.set(MEMORY, `${text ?? ''}${racing}\n`)
        racing = null
        await record.after('bot-1', async () => files.get(MEMORY) ?? null)
      }
      return text
    },
    listNames: async (folder: string) =>
      [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    replaceText: async (path: string, expected: string, text: string) => {
      beforeReplace()
      if (failing > 0) {
        failing -= 1
        return false
      }
      if (files.get(path) !== expected) {
        return false
      }
      files.set(path, text)
      return true
    },
    writeText: async (path: string, text: string, options?: { exclusive?: boolean }) => {
      if (options?.exclusive && files.has(path)) {
        return false
      }
      files.set(path, text)
      return true
    }
  }
  const journals = new Map<string, AgentJournalRenderItem[]>()
  const record = createBotMemoryRecord(fs)
  const context = createBotTurnContext(
    fs,
    undefined,
    {
      sourcesAfter: async (sessionId, after) =>
        botMemorySourcesOf(
          (journals.get(sessionId) ?? [])
            .filter((item) => after === null || item.sequence > after)
            .map(({ body }) => body)
        ),
      turnRanSince: async (sessionId, opened) =>
        (journals.get(sessionId) ?? []).some(
          ({ body }) =>
            body.kind === 'turn' &&
            (body.state === 'running' || opened === null || (body.completedAt ?? opened) >= opened)
        )
    },
    undefined,
    record,
    undefined,
    undefined,
    undefined,
    undefined,
    turnEndWaitMs
  )
  const notes: string[] = []
  /** `delivered: false`: the agent resumed, so what it holds is unknown. */
  const conversation = (sessionId: string, delivered = true) => {
    context.launched(
      sessionId,
      'bot-1',
      FOLDER,
      { soul: 'Be brief.', memory },
      delivered,
      HELD_BOT_RULES,
      !delivered
    )
    const journal: AgentJournalRenderItem[] = []
    journals.set(sessionId, journal)
    const show = (bodies: AgentJournalItemBody[]): void => {
      for (const body of bodies) {
        journal.push({
          itemId: `${sessionId}-${journal.length}`,
          revision: 1,
          sequence: journal.length + 1,
          observedAt: 1,
          body
        })
      }
    }
    return {
      /** A turn start: what its agent is sent, now given. */
      started: async () => {
        context.handedOver?.(sessionId, said('go'))
        const plan = await context.plan(sessionId, said('go'))
        plan?.given(TAKEN)
        return plan?.text ?? null
      },
      /** A turn start the ride-along doesn't go with, such as a message with an attachment or mail:
       *  what its agent is sent, now given unless the agent never took it. */
      startedUncarried: async (taken = true) => {
        const message = said('see attached')
        context.handedOver?.(sessionId, message)
        const plan = await context.launchUpdate?.(sessionId, message)
        if (taken) {
          plan?.given(TAKEN)
        }
        return plan?.text ?? null
      },
      /** A turn start returning the full plan (text + note), without swallowing it. */
      startPlan: async (kind: 'plan' | 'launchUpdate') => {
        const message = kind === 'plan' ? said('go') : said('see attached')
        context.handedOver?.(sessionId, message)
        const plan =
          kind === 'plan'
            ? await context.plan(sessionId, message)
            : await context.launchUpdate?.(sessionId, message)
        plan?.given(TAKEN)
        return plan ?? null
      },
      /** Rows of a turn still running. */
      running: show,
      /** Starts `turnEnded` whose `readItems` waits on `gate` before returning. */
      beginEnded: (gate: Promise<void>, ...bodies: AgentJournalItemBody[]) => {
        show(bodies)
        context.turnEnded?.(
          sessionId,
          `t${journal.length}`,
          async () => {
            await gate
            return { items: journal, openerIds: new Map() }
          },
          async (_id, body) => void notes.push(`${sessionId}: ${body.text}`)
        )
      },
      /** Rows the conversation shows, then the end of what ran (one turn or a queued batch). */
      ended: async (...bodies: AgentJournalItemBody[]) => {
        show(bodies)
        context.turnEnded?.(
          sessionId,
          `t${journal.length}`,
          async () => ({ items: journal, openerIds: new Map() }),
          async (_id, body) => void notes.push(`${sessionId}: ${body.text}`)
        )
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
    }
  }
  return {
    conversation,
    notes,
    read: () => files.get(MEMORY) ?? '',
    write: (text: string) => files.set(MEMORY, text),
    writeSoul: (text: string) => files.set(SOUL, text),
    raceNextRead: (line: string) => (racing = line),
    remove: () => files.delete(MEMORY),
    /** Forget, as Settings runs it, or as a chat's own `orca bot memory forget` does. */
    forget: (fact: string, sessionId?: string) =>
      record.forget(
        'bot-1',
        FOLDER,
        fact,
        sessionId ? { kind: 'bot', sessionId } : { kind: 'owner' }
      ),
    /** A tidy-up or Settings edit: `change` from the record's queue. */
    change: (author: 'tidy-up' | 'owner', change: BotMemoryChange) =>
      record.change('bot-1', FOLDER, { kind: author }, () => change),
    /** The owner's save of `path` from an editor tab, as the host's file save runs it. */
    editorSave: (path: string) =>
      botMemoryEditorSave(path, {
        bots: () => [{ id: 'bot-1', folder: 'scout' }],
        botsRoot: () => dirname(FOLDER),
        fs,
        record
      }),
    onReplace: (run: () => void) => (beforeReplace = run),
    failReplaces: (count: number) => (failing = count)
  }
}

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

  it("a running Slack turn's fact stays tagged when an owner turn beside it ends first", async () => {
    const { conversation, read, write } = bot('')
    const chat = conversation('chat')
    const slack = conversation('slack')
    slack.running([said('a', asker('Dana')), edits('- X')])
    write('- X\n')
    await chat.ended(said('hi'))
    expect(sources(read())).toEqual([['X', DANA]])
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

describe('two conversations writing one MEMORY.md', () => {
  const OLD = '# Memory\n- 2026-11-01 owner fact\n'
  const TUESDAY = '- 2026-11-06 releases go out Tuesdays'
  /** A whole-file rewrite from a shell, which no edit card shows. */
  const shellWrite: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'shell',
    input: { command: 'python3 -c \'open("MEMORY.md","w").write(...)\'' },
    state: 'completed'
  }

  it('puts back a fact another chat added when a shell rewrite drops it', async () => {
    const { conversation, read, write } = bot(OLD)
    const release = conversation('release')
    const review = conversation('review')
    await review.ended(said('hi'))
    write(`# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`)
    await release.ended(said('remember releases go out Tuesdays'), edits(TUESDAY))
    write('# Memory\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n')
    await review.ended(said('remember reviews want two approvals'), shellWrite)

    expect(read()).toBe(
      `# Memory\n${TUESDAY}\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n`
    )
  })

  it('puts it back however much of the file the rewriting chat had been given', async () => {
    const lines = Array.from({ length: 201 }, (_, index) => `- 2026-11-01 fact ${index + 1}`)
    const { conversation, read, write } = bot(`${lines.join('\n')}\n`)
    const chat = conversation('chat')
    // The launch quoted the first 200 lines; a rewrite of those drops the 201st.
    write(`${lines.slice(0, 200).join('\n')}\n`)
    await chat.ended(said('tidy memory'), shellWrite)

    expect(read()).toBe(`${lines.join('\n')}\n`)
  })

  it('keeps a fact out once Forget took it, from Settings or the bot, even mid-turn', async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const release = conversation('release')
    const review = conversation('review')
    write(`# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`)
    await release.ended(said('remember releases go out Tuesdays'), edits(TUESDAY))
    review.running([said('remember reviews want two approvals')])
    write(
      `# Memory\n${TUESDAY}\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n`
    )
    expect(await forget('releases go out Tuesdays')).toBe(true)
    await review.ended(edits('reviews'))

    expect(read()).toBe(
      '# Memory\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n'
    )
    expect(await forget('releases go out Tuesdays')).toBe(false)
  })

  it('keeps a fact out that Forget took mid-turn when the turn rewrites the file from its earlier copy', async () => {
    const { conversation, forget, read, write } = bot(
      `# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`
    )
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(`${earlier}- 2026-11-07 reviews want two approvals\n`)
    await chat.ended(said('remember reviews want two approvals'), shellWrite)

    expect(read()).toBe(
      '# Memory\n- 2026-11-01 owner fact\n- 2026-11-07 reviews want two approvals\n'
    )
  })

  it('keeps a fact out that Forget took mid-turn though it was the only line', async () => {
    const { conversation, forget, read, write } = bot(`${TUESDAY}\n`)
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(earlier)
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).not.toContain('releases go out Tuesdays')
  })

  it('keeps a fact the turn wrote again with a new date beside its earlier copy', async () => {
    const { conversation, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(`${earlier}- 2026-11-07 releases go out Tuesdays\n`)
    await chat.ended(said('releases still go out Tuesdays'), shellWrite)

    expect(read()).toContain('- 2026-11-07 releases go out Tuesdays')
  })

  it('keeps a fact out that a tidy-up took mid-turn from a rewrite of the earlier copy', async () => {
    const { change, conversation, read, write } = bot(
      `# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`
    )
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    await change('tidy-up', { added: [], removed: [{ line: TUESDAY, after: '# Memory' }] })
    write(earlier)
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe('# Memory\n- 2026-11-01 owner fact\n')
  })

  it('keeps a fact Settings put back after a Forget, and one a later turn adds again', async () => {
    const { change, conversation, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    await change('owner', { added: [{ line: TUESDAY, after: '# Memory' }], removed: [] })
    write(earlier)
    await chat.ended(said('hi'), shellWrite)
    expect(read()).toBe(`# Memory\n${TUESDAY}\n`)

    expect(await forget('releases go out Tuesdays')).toBe(true)
    await chat.started()
    write(`# Memory\n${TUESDAY}\n`)
    await chat.ended(said('releases go out Tuesdays again'), edits(TUESDAY))
    expect(read()).toContain(TUESDAY)
  })

  it('lets a later turn add back a line Forget took that only the file had', async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const chat = conversation('chat')
    await chat.started()
    write(`${OLD}${TUESDAY}\n`)
    expect(await forget('releases go out Tuesdays')).toBe(true)
    await chat.ended(said('remember releases go out Tuesdays'), edits(TUESDAY))

    await chat.started()
    write(`${read()}${TUESDAY}\n`)
    await chat.ended(said('releases do go out Tuesdays'), edits(TUESDAY))
    expect(read()).toContain(TUESDAY)
  })

  it('keeps a fact out in the wording the turn read, though the file had dropped its source', async () => {
    const tagged = `${TUESDAY} · from: Slack, Dana`
    const { conversation, forget, read, write } = bot(`# Memory\n${tagged}\n`)
    const chat = conversation('chat')
    await chat.started()
    write(`# Memory\n${TUESDAY}\n`)
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(`# Memory\n${tagged}\n`)
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe('# Memory\n')
  })

  it('lets a turn after a Forget add the line again when a launch read landed it meanwhile', async () => {
    const files = new Map([[MEMORY, `# Memory\n${TUESDAY}\n`]])
    const record = createBotMemoryRecord({
      readText: async (path) => files.get(path) ?? null,
      writeText: async () => false,
      replaceText: async (path, _expected, text) => {
        files.set(path, text)
        record.started('bot-1', text)
        return true
      }
    })
    expect(
      await record.forget('bot-1', FOLDER, 'releases go out Tuesdays', { kind: 'owner' })
    ).toBe(true)

    expect(record.removedSince('bot-1', record.version('bot-1'), [TUESDAY])).toEqual([])
  })

  it('keeps out a line the owner deleted by hand and saved from the editor', async () => {
    const { conversation, editorSave, read, write } = bot(
      `# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`
    )
    const chat = conversation('chat')
    await chat.started()
    await chat.ended(said('hi'))
    const saved = await editorSave(MEMORY)
    write(OLD)
    saved?.(OLD)
    await chat.started()
    await chat.ended(said('anything new?'))

    expect(read()).toBe(OLD)
  })

  it('leaves a save of any other file unrecorded', async () => {
    const { editorSave } = bot(OLD)

    expect(await editorSave(SOUL)).toBeNull()
    expect(await editorSave('/home/me/notes/MEMORY.md')).toBeNull()
  })

  it('a Forget whose write keeps losing fails and leaves the fact recorded', async () => {
    const { conversation, failReplaces, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    const chat = conversation('chat')
    failReplaces(3)
    await expect(forget('releases go out Tuesdays')).rejects.toThrow('MEMORY.md kept changing')
    write('# Memory\n')
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe(`# Memory\n${TUESDAY}\n`)
  })

  it('a Forget before the first launch is not undone by what that launch read', async () => {
    const { conversation, forget, read } = bot(`# Memory\n${TUESDAY}\n`)
    const forgetting = forget('releases go out Tuesdays')
    const chat = conversation('chat')
    expect(await forgetting).toBe(true)
    await chat.ended(said('hi'))

    expect(read()).toBe('# Memory\n')
  })

  it('a Forget before the first launch still records the rest of the file', async () => {
    const lines = Array.from({ length: 201 }, (_, index) => `- 2026-11-01 fact ${index + 1}`)
    const { conversation, forget, read, write } = bot(`${lines.join('\n')}\n- forget this\n`)
    expect(await forget('forget this')).toBe(true)
    const chat = conversation('chat')
    write(`${lines.slice(0, 200).join('\n')}\n`)
    await chat.ended(said('tidy memory'), shellWrite)

    expect(read()).toBe(`${lines.join('\n')}\n`)
  })

  it('a failed Forget before the first launch leaves the launch to start the record', async () => {
    const { conversation, failReplaces, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    failReplaces(3)
    await expect(forget('releases go out Tuesdays')).rejects.toThrow('MEMORY.md kept changing')
    const chat = conversation('chat')
    write('# Memory\n')
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe(`# Memory\n${TUESDAY}\n`)
  })
})

describe('a chat hears of MEMORY.md edited outside it', () => {
  const OLD = '# Memory\n- 2026-11-01 owner fact\n'
  const ADDED = '- 2026-11-09 deploys freeze on Fridays'
  const shellAppend: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'Bash',
    input: { command: `cat >> MEMORY.md <<'EOF'\n${ADDED}\nEOF` },
    state: 'completed'
  }
  const OUTSIDE = 'changed outside this chat'

  it("not after the bot's own shell append, from its first turn on", async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    expect(await chat.started()).toBeNull()
    write(`${read()}${ADDED}\n`)
    await chat.ended(said('remember the Friday freeze'), shellAppend)
    expect(await chat.started()).toBeNull()
    write(`${read()}- 2026-11-09 second fact\n`)
    await chat.ended(shellAppend)

    expect(await chat.started()).toBeNull()
  })

  it("after another chat's edit while its own turn was still running", async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    const other = conversation('s2')
    await chat.started()
    other.running([said('remember the freeze'), { kind: 'turn', turnId: 'o1', state: 'running' }])
    write(`${read()}${ADDED}\n`)
    await chat.ended(said('what do you know?'), shellAppend)

    expect(await chat.started()).toContain(OUTSIDE)
  })

  it("after another chat's edit beside its own explicit edit", async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    const other = conversation('s2')
    await chat.started()
    await chat.ended(said('hi'))
    await chat.started()
    other.running([said('remember the freeze'), { kind: 'turn', turnId: 'o1', state: 'running' }])
    write(`${read()}- 2026-11-09 own fact\n`)
    write(`${read()}${ADDED}\n`)
    await chat.ended(said('remember my fact'), edits('- 2026-11-09 own fact'))

    expect(await chat.started()).toContain(ADDED)
  })

  it('on a turn no person started, once, so the next turn does not send it again', async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    await chat.started()
    await chat.ended(said('hi'))
    write(`${read()}${ADDED}\n`)
    expect(await chat.startedUncarried()).toContain(ADDED)
    await chat.ended(said('see attached'), {
      kind: 'tool-call',
      name: 'Read',
      input: { file_path: 'notes.png' },
      state: 'completed'
    })

    expect(await chat.started()).toBeNull()
  })

  it('after a hand edit between turns, though a turn its agent never took wrote memory', async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    await chat.started()
    await chat.ended(said('hi'))
    write(`${read()}${ADDED}\n`)
    await chat.startedUncarried(false)
    write(`${read()}- 2026-11-09 own fact\n`)
    await chat.ended(said('see attached'), edits('- 2026-11-09 own fact'))

    expect(await chat.started()).toContain(ADDED)
  })

  it('not after its own write on a turn no person started', async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    await chat.started()
    await chat.ended(said('hi'))
    expect(await chat.startedUncarried()).toBeNull()
    write(`${read()}- 2026-11-09 own fact\n`)
    await chat.ended(said('see attached'), edits('- 2026-11-09 own fact'))

    expect(await chat.startedUncarried()).toBeNull()
    expect(await chat.started()).toBeNull()
  })

  it('not after its own write on the turn that resent its files after a resume', async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1', false)
    const resent = await chat.startedUncarried()
    expect(resent).toContain('Be brief.')
    expect(resent).toContain('owner fact')
    write(`${read()}- 2026-11-09 own fact\n`)
    await chat.ended(said('see attached'), edits('- 2026-11-09 own fact'))

    expect(await chat.startedUncarried()).toBeNull()
    expect(await chat.started()).toBeNull()
  })

  it.each(['started', 'startedUncarried'] as const)(
    "after another chat's write recorded while the %s turn read the file",
    async (start) => {
      const OTHER = '- 2026-11-09 other fact'
      const { conversation, raceNextRead, read, write, writeSoul } = bot(OLD)
      const chat = conversation('s1')
      await chat.started()
      await chat.ended(said('hi'))
      // A change of its own, so the turn has something to carry and is given.
      writeSoul('Be brief. And kind.')
      raceNextRead(OTHER)
      expect(await chat[start]()).toContain('And kind.')
      write(`${read()}- 2026-11-09 own fact\n`)
      await chat.ended(said('remember mine'), edits('- 2026-11-09 own fact'))

      expect(await chat.started()).toContain(OTHER)
    }
  )

  it("after another chat's turn that ended during its own", async () => {
    const { conversation, read, write } = bot(OLD)
    const chat = conversation('s1')
    const other = conversation('s2')
    await chat.started()
    await other.started()
    write(`${read()}${ADDED}\n`)
    await other.ended(said('remember the freeze'), shellAppend)
    write(`${read()}- 2026-11-09 own fact\n`)
    await chat.ended(said('remember my fact'), shellAppend)

    expect(await chat.started()).toContain(ADDED)
  })

  it('not after its own Forget and replacement line, the way the preamble replaces a fact', async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const chat = conversation('s1')
    await chat.started()
    await chat.ended(said('hi'))
    await chat.started()
    const forgetCommand: AgentJournalItemBody = {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'orca bot memory forget --fact "owner fact"' },
      state: 'completed'
    }
    expect(await forget('owner fact', 's1')).toBe(true)
    write(`${read()}- 2026-11-09 owner fact, revised\n`)
    await chat.ended(
      said('that fact changed'),
      forgetCommand,
      edits('- 2026-11-09 owner fact, revised')
    )

    expect(await chat.started()).toBeNull()
  })

  it("after another chat's Forget while its turn ran", async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const chat = conversation('s1')
    conversation('s2')
    await chat.started()
    write(`${read()}${ADDED}\n`)
    expect(await forget('owner fact', 's2')).toBe(true)
    await chat.ended(said('remember the freeze'), shellAppend)

    expect(await chat.started()).toContain(OUTSIDE)
  })

  it('after a Forget from Settings while its turn ran', async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const chat = conversation('s1')
    await chat.started()
    write(`${read()}${ADDED}\n`)
    expect(await forget('owner fact')).toBe(true)
    await chat.ended(said('remember the freeze'), shellAppend)

    const sent = await chat.started()
    expect(sent).toContain(OUTSIDE)
    // Forgotten: told as removed, never as a fact it still has.
    expect(sent).toContain('Removed:\n<<<\n- 2026-11-01 owner fact\n>>>')
  })

  it.each(['plan', 'launchUpdate'] as const)(
    'not when a %s turn opens while the previous turn end is still in flight',
    async (kind) => {
      const { conversation, read, write } = bot(OLD)
      const chat = conversation('s1')
      expect(await chat.started()).toBeNull()
      write(`${read()}${ADDED}\n`)
      const gate = Promise.withResolvers<void>()
      chat.beginEnded(gate.promise, said('remember the Friday freeze'), shellAppend)
      const next = chat.startPlan(kind)
      await new Promise((resolve) => setTimeout(resolve, 0))
      gate.resolve()

      expect(await next).toBeNull()
    }
  )

  it('proceeds after a never-settling turn end times out and does not wait again on the next turn', async () => {
    vi.useFakeTimers()
    try {
      const { conversation, read, write } = bot(OLD, 25)
      const chat = conversation('s1')
      expect(await chat.started()).toBeNull()
      write(`${read()}${ADDED}\n`)
      chat.beginEnded(new Promise<void>(() => {}), said('remember the Friday freeze'), shellAppend)

      let firstSettled = false
      const first = chat.startPlan('plan').then((plan) => {
        firstSettled = true
        return plan
      })
      await Promise.resolve()
      expect(firstSettled).toBe(false)

      await vi.advanceTimersByTimeAsync(25)
      expect((await first)?.text).toContain(OUTSIDE)

      // The wedged turn end was evicted on timeout, so the following turn resolves without waiting.
      expect(await chat.startPlan('plan')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('proceeds immediately when the previous turn end rejects', async () => {
    vi.useFakeTimers()
    try {
      const { conversation, read, write } = bot(OLD, 2_000)
      const chat = conversation('s1')
      expect(await chat.started()).toBeNull()
      write(`${read()}${ADDED}\n`)
      const failing = Promise.reject(new Error('read failed'))
      // Catch on the local ref so Node does not flag it before turnEnded awaits it.
      failing.catch(() => {})
      chat.beginEnded(failing, said('remember the Friday freeze'), shellAppend)

      expect((await chat.startPlan('plan'))?.text).toContain(OUTSIDE)
    } finally {
      vi.useRealTimers()
    }
  })
})
