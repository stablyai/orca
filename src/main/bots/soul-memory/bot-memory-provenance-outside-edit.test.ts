import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { FOLDER, SOUL, bot, edits, said } from './bot-memory-provenance.test-fixture'
import { BotSoulRecord, SOUL_SETTLES_MS, type BotSoulAuthor } from './bot-soul-record'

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

  it('names somebody for a change of SOUL.md only where their one save is all of it', async () => {
    vi.useFakeTimers()
    try {
      const { conversation, editorSave, soulChanges, writeSoul } = bot(OLD)
      const settle = () => vi.advanceTimersByTimeAsync(SOUL_SETTLES_MS)
      const chat = conversation('s1')
      await chat.started()
      await settle()
      writeSoul('By the bot.')
      await chat.ended(said('hi'), edits('By the bot.', SOUL))
      await settle()
      await chat.started()
      writeSoul('By a shell.')
      await chat.ended(said('again'), shellAppend)
      await settle()
      const saved = await editorSave(SOUL)
      writeSoul('By a person.')
      // Its turn start is faster than the save's own word.
      await chat.started()
      saved?.('By a person.')
      await settle()
      expect(soulChanges).toEqual([
        ['Be brief.', 'By the bot.', 'chat'],
        ['By the bot.', 'By a shell.', undefined],
        ['By a shell.', 'By a person.', 'editor']
      ])

      // A person and the bot in one turn: whose line is whose is not known.
      const both = await editorSave(SOUL)
      writeSoul('By a person and the bot.')
      await chat.ended(said('add yours'), edits('and the bot', SOUL))
      both?.('By a person')
      await settle()
      expect(soulChanges.slice(3)).toEqual([
        ['By a person.', 'By a person and the bot.', undefined]
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('makes one change of SOUL.md out of one save, and none of a bot no team hears of', async () => {
    vi.useFakeTimers()
    try {
      let text: string | null = 'Old.'
      let audit: { team: string; by: object } | undefined = { team: 'k1', by: {} }
      const fs = { readText: vi.fn(async () => text), fileMissing: async () => text === null }
      const soul = new BotSoulRecord(fs, () => audit)
      const changes: [string, string, BotSoulAuthor['kind'] | undefined][] = []
      soul.onChanged = ({ before, after, by }) => void changes.push([before, after, by?.kind])
      const settle = () => vi.advanceTimersByTimeAsync(SOUL_SETTLES_MS)
      const wrote = (before: string, after: string, kind: 'editor' | 'wish' = 'editor') =>
        soul.wrote('b', FOLDER, { kind }, { before, after })
      soul.look('b', FOLDER)
      await settle()
      text = 'Approved.'
      soul.look('b', FOLDER)
      wrote('Old.', 'Approved.', 'wish')
      await settle()
      // Two saves over the same text, whose words come in the other order.
      text = 'C.'
      wrote('Approved.', 'C.')
      wrote('Approved.', 'B.')
      await settle()
      text = null
      soul.look('b', FOLDER)
      await settle()
      expect(changes).toEqual([
        ['Old.', 'Approved.', 'wish'],
        ['Approved.', 'C.', 'editor'],
        ['C.', '', undefined]
      ])
      // Private for a while, then shared again: what changed in between is no team's.
      audit = undefined
      text = 'Private.'
      await settle()
      audit = { team: 'k2', by: {} }
      soul.look('b', FOLDER)
      await settle()
      // Shared with another team while the file is being read.
      text = 'Later.'
      fs.readText.mockImplementationOnce(async () => {
        audit = { team: 'k3', by: {} }
        return text
      })
      wrote('Private.', 'Later.')
      await settle()
      expect(audit.team).toBe('k3')
      expect(changes).toHaveLength(3)
      audit = undefined
      fs.readText.mockClear()
      text = 'Private.'
      wrote('', 'Private.')
      await settle()
      expect([changes.length, fs.readText.mock.calls]).toEqual([3, []])
    } finally {
      vi.useRealTimers()
    }
  })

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
})
