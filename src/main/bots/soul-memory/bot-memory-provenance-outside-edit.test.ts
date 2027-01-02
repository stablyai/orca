import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { SOUL, bot, edits, said } from './bot-memory-provenance.test-fixture'
import { BotSoulRecord } from './bot-soul-record'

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

  it('tells who changed SOUL.md, and never the bot for what somebody else did', async () => {
    const { conversation, editorSave, soulChanges, writeSoul } = bot(OLD)
    const chat = conversation('s1')
    await chat.started()
    writeSoul('By the bot.')
    await chat.ended(said('hi'), edits('By the bot.', SOUL))
    await chat.started()
    writeSoul('By its shell.')
    await chat.ended(said('again'), shellAppend)
    await chat.started()
    const saved = await editorSave(SOUL)
    writeSoul('By the owner.')
    saved?.('By the owner.')
    writeSoul('By another program.')
    // This turn changed nothing itself.
    await chat.ended(said('what now?'))
    await chat.started()
    expect(soulChanges).toEqual([
      ['Be brief.', 'By the bot.', 'chat'],
      ['By the bot.', 'By its shell.', 'chat'],
      ['By its shell.', 'By the owner.', 'editor'],
      ['By the owner.', 'By another program.', 'outside']
    ])
  })

  it('makes no change of SOUL.md out of a read older than a save', async () => {
    const disk = { text: 'Old.' }
    let landed = Promise.resolve()
    const soul = new BotSoulRecord({
      replaceText: async (_path, _before, after) => {
        disk.text = after
        await landed
        return true
      }
    })
    const changes: [string, string, string][] = []
    soul.onChanged(({ before, after, by }) => void changes.push([before, after, by.kind]))
    const outside = { kind: 'outside' } as const
    const home = { id: 'b', folder: 'scout' }
    soul.started('b', 'Old.')
    const before = soul.version('b')
    const save = Promise.withResolvers<void>()
    landed = save.promise
    const saving = soul.replace(home, 'Old.', 'Approved.', { kind: 'wish', id: 'w' })
    const during = soul.version('b')
    soul.found('b', disk.text, outside, during)
    save.resolve()
    await saving
    soul.found('b', 'Old.', outside, before)
    soul.found('b', 'Approved.', outside, during)
    soul.started('b', 'Old.')
    soul.found('b', 'Approved.', outside, soul.version('b'))
    expect(changes).toEqual([['Old.', 'Approved.', 'wish']])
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
