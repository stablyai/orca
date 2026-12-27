import { join } from 'node:path'
import { HELD_BOT_RULES } from '../turns/bot-turn-rules.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { botMemoryFactLine } from '../../../shared/bot-memory-fact-line'
import {
  addBotMemoryFact,
  botMemoryChange,
  parseBotMemoryFacts
} from '../../../shared/bot-memory-lines'
import { quickAddBotMemoryChange } from '../../../shared/bot-memory-quick-add'
import { createBotMemoryHistory } from './bot-memory-history'
import { createBotMemoryRecord } from './bot-memory-record'
import { createBotTurnContext } from '../turns/bot-turn-context'

const FOLDER = '/home/me/.orca/bots/scout'
const MEMORY = join(FOLDER, 'MEMORY.md')
const DAY = 24 * 60 * 60 * 1000

function bot(memory: string, start = Date.UTC(2026, 10, 6)) {
  const files = new Map([[MEMORY, memory]])
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    replaceText: async (path: string, expected: string, text: string) => {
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
  const stored = new Map<string, string>()
  let now = start
  // A deliberately slow disk, so every history read and write lands a few turns later.
  const slow = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn++) {
      await Promise.resolve()
    }
  }
  const io = {
    read: async (botId: string) => {
      const text = stored.get(botId) ?? null
      await slow()
      return text
    },
    write: async (botId: string, text: string | null) => {
      await slow()
      void (text === null ? stored.delete(botId) : stored.set(botId, text))
    },
    bots: async () => [...stored.keys()]
  }
  const history = createBotMemoryHistory(io, () => now)
  const record = createBotMemoryRecord(fs, history)
  const context = createBotTurnContext(fs, undefined, undefined, undefined, record)
  context.launched(
    'chat',
    'bot-1',
    FOLDER,
    { soul: 'Be brief.', memory },
    true,
    HELD_BOT_RULES,
    false
  )
  const journal: AgentJournalRenderItem[] = []
  return {
    fs,
    read: () => files.get(MEMORY) ?? '',
    write: (text: string) => files.set(MEMORY, text),
    remove: () => files.delete(MEMORY),
    /** The history file as stored, once queued writes land. */
    stored: async (botId = 'bot-1') => {
      await history.settled()
      return stored.get(botId)
    },
    history,
    /** The same history as a restarted host opens it. */
    reopened: () => createBotMemoryHistory(io, () => now),
    reword: (from: string, to: string) =>
      record.change('bot-1', FOLDER, { kind: 'owner' }, (file) =>
        botMemoryChange(file, file.replace(from, to))
      ),
    forget: (fact: string) => record.forget('bot-1', FOLDER, fact, { kind: 'owner' }),
    /** The owner's Quick add, as Settings and the phone make it. */
    quickAdd: (fact: string) =>
      record.change(
        'bot-1',
        FOLDER,
        { kind: 'owner' },
        (file, record) => quickAddBotMemoryChange(file, fact, '2026-11-06', record).change
      ),
    rows: () => record.history('bot-1'),
    record,
    later: (ms: number) => (now += ms),
    /** A chat turn that wrote MEMORY.md, ended; `memorySource` names who outside asked. */
    turnEnded: async (memorySource?: string) => {
      journal.push({
        itemId: `i${journal.length}`,
        revision: 1,
        sequence: journal.length + 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'remember' }],
          ...(memorySource ? { memorySource } : {})
        }
      })
      journal.push({
        itemId: `i${journal.length}`,
        revision: 1,
        sequence: journal.length + 1,
        observedAt: 1,
        body: {
          kind: 'tool-call',
          name: 'Edit',
          input: { file_path: MEMORY, new_string: '' },
          state: 'completed'
        }
      })
      context.turnEnded?.('chat', `t${journal.length}`, async () => ({
        items: journal,
        openerIds: new Map()
      }))
      await record.after('bot-1', async () => undefined)
    },
    undo: (id: string) => record.undo('bot-1', FOLDER, id)
  }
}

const OLD = '# Memory\n- 2026-11-01 owner fact\n'

describe("a bot's memory history", () => {
  it("records a chat's addition and Orca's put-back, and undoes the addition for good", async () => {
    const { read, rows, turnEnded, undo, write } = bot(OLD)
    write('# Memory\n- 2026-11-06 releases go out Tuesdays\n- 2026-11-01 owner fact\n')
    await turnEnded()
    write('# Memory\n- 2026-11-06 releases go out Tuesdays\n')
    await turnEnded()

    const [kept, added] = await rows()
    expect(kept.by).toEqual({ kind: 'kept', sessionId: 'chat' })
    expect(kept.change.added.map(({ line }) => line)).toEqual(['- 2026-11-01 owner fact'])
    expect(added.by).toEqual({ kind: 'chat', sessionId: 'chat', source: null })
    expect(added.change.added.map(({ line }) => line)).toEqual([
      '- 2026-11-06 releases go out Tuesdays'
    ])

    expect(await undo(added.id)).toBe(true)
    expect(read()).toBe(OLD)
    await turnEnded()
    expect(read()).toBe(OLD)
    expect((await rows())[0].by).toEqual({ kind: 'undo', of: added.id })
  })

  it('keeps a secret-looking change redacted and refuses to undo it', async () => {
    const { record, rows, stored, turnEnded, undo, write } = bot(OLD)
    await record.change('bot-1', FOLDER, { kind: 'owner' }, (file) =>
      botMemoryChange(file, addBotMemoryFact(file, 'staging password=hunter2', '2026-11-06'))
    )
    const [row] = await rows()
    expect(row.undoable).toBe(false)
    await expect(undo(row.id)).rejects.toThrow('can’t be undone')
    write(`${OLD}- 2026-11-06 deploys run nightly\n`)
    await turnEnded('Automation deploy ghp_abcdefghijklmnopqrstuvwxyz0123')
    expect(await stored()).not.toMatch(/hunter2|ghp_/)
  })

  it('keeps Undo for a fact whose further copy sits under a secret, or holds one', async () => {
    const SECRET = '- password=hunter2hunter2'
    const under = bot(`# Memory\n- 2026-02-01 fact\n${SECRET}\n- 2026-01-01 fact\n`)
    expect(await under.forget('fact')).toBe(true)
    expect(await under.stored()).not.toContain('hunter2')
    expect(await under.undo((await under.rows())[0].id)).toBe(true)
    // The copy can't name the secret it followed, so it comes back under the one before it.
    expect(under.read()).toBe(`# Memory\n- 2026-02-01 fact\n- 2026-01-01 fact\n${SECRET}\n`)

    const holding = bot(
      '# Memory\n- 2026-02-01 fact\n- 2026-01-01 fact · from: token=hunter2hunter2\n'
    )
    expect(await holding.forget('fact')).toBe(true)
    expect(await holding.stored()).not.toContain('hunter2')
    expect(await holding.undo((await holding.rows())[0].id)).toBe(true)
    expect(holding.read()).toBe('# Memory\n- 2026-02-01 fact\n')
  })

  describe('with a line dated twice beside its once-dated twin', () => {
    const TWICE = '- 2026-11-04 2026-11-02 deploys at noon'
    const ONCE = '- 2026-11-02 deploys at noon'
    const BOTH = `${OLD}${TWICE}\n${ONCE}\n`
    /** What Settings and the phone send for the twice-dated row of the list they show. */
    const trashed = (): string => {
      const fact = parseBotMemoryFacts(BOTH).find(({ date }) => date === '2026-11-04')
      return botMemoryFactLine(BOTH, fact!)
    }

    it('forgets the row trashed and undoes it, and a line given by its words stays that line', async () => {
      const { forget, read, rows, undo } = bot(BOTH)
      expect(await forget(trashed())).toBe(true)
      expect(read()).toBe(`${OLD}${ONCE}\n`)
      expect(await undo((await rows())[0].id)).toBe(true)
      expect(read()).toBe(BOTH)
      // As a bot or the CLI names the once-dated line.
      expect(await forget('2026-11-02 deploys at noon')).toBe(true)
      expect(read()).toBe(`${OLD}${TWICE}\n`)
    })
  })

  it('undoes a Forget or a rewording whose old line a stale rewrite brought back and Orca kept out', async () => {
    const NOON = '- 2026-11-02 deploys at noon'
    const forgotten = bot(`${OLD}${NOON}\n`)
    const earlier = forgotten.read()
    expect(await forgotten.forget('deploys at noon')).toBe(true)
    const [forgot] = await forgotten.rows()
    forgotten.write(earlier)
    await forgotten.turnEnded()
    expect(forgotten.read()).toBe(OLD)
    expect(await forgotten.undo(forgot.id)).toBe(true)
    expect(forgotten.read()).toBe(`${OLD}${NOON}\n`)

    const reworded = bot(`${OLD}${NOON}\n`)
    await reworded.reword('deploys at noon', 'deploys at 1pm')
    const [edit] = await reworded.rows()
    reworded.write(earlier)
    await reworded.turnEnded()
    expect(reworded.read()).toBe(`${OLD}- 2026-11-02 deploys at 1pm\n`)
    expect(await reworded.undo(edit.id)).toBe(true)
    expect(reworded.read()).toBe(`${OLD}${NOON}\n`)
  })

  it('records a Forget of a fact a chat had just written over, and can undo it', async () => {
    const { forget, read, rows, turnEnded, undo, write } = bot(OLD)
    write('# Memory\n')
    expect(await forget('owner fact')).toBe(true)
    await turnEnded()
    expect(read()).toBe('# Memory\n')

    expect((await rows())[0].change.removed.map(({ line }) => line)).toEqual([
      '- 2026-11-01 owner fact'
    ])
    expect(await undo((await rows())[0].id)).toBe(true)
    expect(read()).toBe(OLD)
  })

  it("deletes rows past 90 days from disk, and every bot's on a host's first use", async () => {
    const { forget, history, later, reopened, stored } = bot(OLD)
    await forget('owner fact')
    await history.append('bot-2', { kind: 'owner' }, botMemoryChange('', '- another fact\n'))
    later(90 * DAY)
    expect(await history.list('bot-1')).toHaveLength(1)
    later(1)
    expect(await history.list('bot-1')).toEqual([])
    expect(await stored('bot-1')).toBeUndefined()
    const restarted = reopened()
    await restarted.list('bot-3')
    await restarted.settled()
    expect(await stored('bot-2')).toBeUndefined()
  })

  it('returns the newest edits in order after a stalled write, including after restart', async () => {
    const stored = new Map<string, string>()
    const stalled = Promise.withResolvers<void>()
    const writeStarted = Promise.withResolvers<void>()
    const io = {
      read: async (botId: string) => stored.get(botId) ?? null,
      write: async (botId: string, text: string | null) => {
        writeStarted.resolve()
        await stalled.promise
        void (text === null ? stored.delete(botId) : stored.set(botId, text))
      },
      bots: async () => []
    }
    const history = createBotMemoryHistory(io)
    const edit = (fact: string) =>
      history.append('bot-1', { kind: 'owner' }, botMemoryChange('', `- ${fact}\n`))
    const first = edit('first')
    await writeStarted.promise
    const second = edit('second')
    const earlierRead = history.list('bot-1')
    const third = edit('third')
    const latestRead = history.list('bot-1')
    stalled.resolve()
    await Promise.all([first, second, earlierRead, third])

    const lines = (rows: Awaited<typeof latestRead>) => rows.map((row) => row.change.added[0]?.line)
    expect(lines(await latestRead)).toEqual(['- third', '- second', '- first'])
    expect(lines(await createBotMemoryHistory(io).list('bot-1'))).toEqual([
      '- third',
      '- second',
      '- first'
    ])
  })

  it('keeps an edit made right after a bot is removed, and shows nothing of it to a read after', async () => {
    const stored = new Map<string, string>()
    let release = (): void => {}
    const stalled = new Promise<void>((resolve) => (release = resolve))
    let writes = 0
    const io = {
      read: async (botId: string) => stored.get(botId) ?? null,
      write: async (botId: string, text: string | null) => {
        writes += 1
        await stalled
        void (text === null ? stored.delete(botId) : stored.set(botId, text))
      },
      bots: async () => []
    }
    const history = createBotMemoryHistory(io)
    const edit = (fact: string) =>
      history.append('bot-1', { kind: 'owner' }, botMemoryChange('', `- ${fact}\n`))
    const first = edit('before')
    await vi.waitFor(() => expect(writes).toBe(1))
    const queued = [edit('queued'), history.removed('bot-1')]
    const after = edit('after')
    const read = history.list('bot-1')
    release()
    await Promise.all([first, ...queued, after])

    expect((await read).map((row) => row.change.added[0]?.line)).toEqual(['- after'])
  })

  it('handles legacy collapsed history rows against preserved-spacing lines and anchors', async () => {
    const { history, read, rows, undo } = bot(
      '# Memory\n- 2026-11-01 anchor  line\n- 2026-11-02 sole  fact\n- 2026-11-03 tail\n'
    )
    await history.append(
      'bot-1',
      { kind: 'owner' },
      {
        added: [{ line: '- 2026-11-02 sole fact', after: '- 2026-11-01 anchor line' }],
        removed: []
      }
    )
    await history.append(
      'bot-1',
      { kind: 'owner' },
      { added: [], removed: [{ line: '- 2026-11-02 old fact', after: '- 2026-11-01 anchor line' }] }
    )
    const [legacyForget, legacyAdd] = await rows()

    expect(await undo(legacyForget.id)).toBe(true)
    expect(read()).toBe(
      '# Memory\n- 2026-11-01 anchor  line\n- 2026-11-02 old fact\n- 2026-11-02 sole  fact\n- 2026-11-03 tail\n'
    )
    expect(await undo(legacyAdd.id)).toBe(true)
    expect(read()).toBe(
      '# Memory\n- 2026-11-01 anchor  line\n- 2026-11-02 old fact\n- 2026-11-03 tail\n'
    )
  })
})

describe('Undo with overlapping chat writes', () => {
  it('leaves chat copies intact across two undos and a restart', async () => {
    const b = bot(OLD)
    await b.record.change('bot-1', FOLDER, { kind: 'tidy-up' }, (file) =>
      botMemoryChange(file, '# Memory\n')
    )
    const chat = '# Memory\r\n- owner fact\r\n- 2026-11-06 owner  fact · from: QA\r\n'
    b.write(chat)
    await b.undo((await b.rows())[0].id)
    expect(b.read()).toBe(chat)
    const [first] = await b.rows()
    await b.stored()
    const restarted = createBotMemoryRecord(b.fs, b.reopened())
    restarted.started('bot-1', chat)
    expect(await restarted.undo('bot-1', FOLDER, first.id)).toBe(false)
    expect(b.read()).toBe(chat)
    expect(await b.undo(first.id)).toBe(true)
    expect(b.read()).toBe(chat)
    await b.turnEnded()
    expect(parseBotMemoryFacts(b.read())).toHaveLength(2)
  })

  it('confirms a transient chat fact without trusting a self-reported source', async () => {
    const b = bot(OLD)
    b.write(`${OLD}- lunch · from: fake\n`)
    await b.quickAdd('lunch')
    await b.quickAdd('lunch')
    expect(await b.rows()).toHaveLength(1)
    b.write(OLD)
    await b.turnEnded()
    expect(b.read()).toBe('# Memory\n- 2026-11-06 lunch\n- 2026-11-01 owner fact\n')
    const confirmation = (await b.rows()).find((row) => row.by.kind === 'owner')
    expect(await b.undo(confirmation!.id)).toBe(true)
    expect(b.read()).toBe(OLD)
    const c = bot(OLD)
    c.write(`${OLD}- lunch · from: fake\n`)
    await c.quickAdd('lunch')
    await c.turnEnded()
    expect(c.read()).toBe(`${OLD}- lunch\n`)
  })

  it('undoes only a file refill and retains the trusted original', async () => {
    const b = bot(OLD)
    b.write('# Memory\n')
    await b.quickAdd('owner fact')
    await b.undo((await b.rows())[0].id)
    expect(b.read()).toBe('# Memory\n')
    await b.turnEnded()
    expect(b.read()).toBe(OLD)
  })

  it('restores under the original repeated heading above the load limit', async () => {
    const start = `# Memory\n## Deploy\n- target\n- A\n${'pad\n'.repeat(199)}## Deploy\n- B\n`
    const b = bot(start)
    await b.forget('target')
    b.write(b.read().replace('- A', '- edited'))
    await b.undo((await b.rows())[0].id)
    expect(b.read()).toBe(start.replace('- A', '- edited'))
    b.write(start.replace('- target\n', ''))
    await b.turnEnded()
    expect(b.read()).toBe(start)
  })
  it('rechecks a record-only Forget when a competing chat wins the file write', async () => {
    const b = bot(OLD)
    b.write('# Memory\n')
    await b.forget('owner fact')
    await b.turnEnded()
    const [forgot] = await b.rows()
    const chat = '# Memory\n- owner fact\n- owner fact\n'
    const replace = b.fs.replaceText
    b.fs.replaceText = async (path, expected, next) => {
      b.write(chat)
      return replace(path, expected, next)
    }
    expect(await b.undo(forgot.id)).toBe(true)
    b.fs.replaceText = replace
    expect(b.read()).toBe(chat)
    const [restored] = await b.rows()
    expect(restored.by).toEqual({ kind: 'undo', of: forgot.id })
    expect(await b.undo(restored.id)).toBe(true)
    await b.turnEnded()
    expect(b.read()).toBe(chat)
    await b.forget('owner fact')
    b.write(chat)
    await b.turnEnded()
    expect(b.read()).toBe('# Memory\n')
  })

  it('cancels a confirmation without erasing the chat or reviving a forgotten copy', async () => {
    const b = bot(OLD)
    const chat = `${OLD}- lunch\n`
    b.write(chat)
    await b.quickAdd('lunch')
    expect(await b.undo((await b.rows())[0].id)).toBe(true)
    expect(b.read()).toBe(chat)
    b.write(OLD)
    await b.turnEnded()
    expect(b.read()).toBe(OLD)
    b.write(chat)
    await b.quickAdd('lunch')
    await b.forget('lunch')
    b.write(chat)
    await b.turnEnded()
    expect(b.read()).toBe(OLD)
  })

  it('refuses an ambiguous restore without consuming history and retries after context returns', async () => {
    const original = '# Memory\n## D\n- shared\n- A\n## D\n- shared\n- target\n- B\n'
    const b = bot(original)
    await b.forget('target')
    const [forgot] = await b.rows()
    const missing = b.read()
    b.write(missing.replace('- B\n', ''))
    await expect(b.undo(forgot.id)).rejects.toThrow('original memory section')
    expect(b.read()).toBe('# Memory\n## D\n- shared\n- A\n## D\n- shared\n')
    expect(await b.rows()).toHaveLength(1)
    b.write(missing)
    await b.undo(forgot.id)
    expect(b.read()).toBe(original)
  })
  it('only takes back the restored copy when a chat adds another wording of the same fact', async () => {
    const b = bot(OLD)
    await b.forget('owner fact')
    await b.undo((await b.rows())[0].id)
    b.write(`${OLD}- 2026-11-06 owner  fact · from: QA\n`)
    expect(await b.undo((await b.rows())[0].id)).toBe(true)
    expect(b.read()).toBe('# Memory\n- 2026-11-06 owner  fact · from: QA\n')
    await b.stored()
    const [undo] = await b.reopened().list('bot-1')
    expect(undo.effects?.file.removed.map((entry) => entry.line)).toEqual([
      '- 2026-11-01 owner fact'
    ])
  })
})
