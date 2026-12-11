import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { said, edits, bot } from './bot-memory-provenance-turn.test-fixture'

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
