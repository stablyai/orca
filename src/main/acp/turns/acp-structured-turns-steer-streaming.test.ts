import { afterEach, describe, expect, it } from 'vitest'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)

describe('a message sent while agy is replying', () => {
  it('is sent at once and starts its turn at the next reply, leaving the one in flight whole', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    // A session's first prompt reports usage before it runs.
    h.usage()
    h.thought('Thinking')
    await tick()

    h.send('m2', 'follow-up')
    await tick()
    expect(h.prompts).toHaveLength(2)
    expect(h.turns.heldSends).toContain('m2')

    h.reply('The answer')
    h.reply(' in full.')
    h.usage()
    h.toolCall()
    h.toolDone()
    // Neither a replayed line nor a subagent's shows this session's next reply.
    h.notify({ _meta: { isReplay: true } }, 'Replayed')
    h.notify({ sessionId: 'child-1' }, 'From a subagent')
    await tick()
    expect(h.turns.heldSends).toContain('m2')
    expect(h.turns.acceptsRequests).toBe(true)

    h.reply('Follow-up answer.')
    await tick()
    expect(h.turns.heldSends).not.toContain('m2')
    h.usage()
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()

    expect(h.replies()).toEqual([
      { text: 'The answer in full.', turn: 'm1' },
      { text: 'Follow-up answer.', turn: 'm2' }
    ])
    expect(h.settlements.map(({ clientMessageId }) => clientMessageId)).toEqual(['m1', 'm2'])
    expect(h.turns.running).toBe(false)
  })

  it('sent after a reply ends, waits out the tool calls that reply asked for', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('Looking.')
    h.usage()
    await tick()

    h.send('m2', 'follow-up')
    await tick()
    h.toolCall()
    h.toolDone()
    await tick()
    expect(h.turns.heldSends).toContain('m2')

    h.reply('Follow-up answer.')
    await tick()
    expect(h.turns.heldSends).not.toContain('m2')
  })

  it('starts its turn at a reply that only calls tools', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.toolCall()
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    h.toolDone()
    await tick()
    expect(h.turns.heldSends).toContain('m2')

    h.usage()
    await tick()
    expect(h.turns.heldSends).not.toContain('m2')
  })

  type Harness = Awaited<ReturnType<typeof createAgyHarness>>
  const endings: Record<string, (h: Harness) => void> = {
    answered: (h) => h.agent.reply(h.prompts[1], { stopReason: 'end_turn' }),
    stopped: (h) => {
      h.turns.stop(5_000)
      h.agent.reply(h.prompts[1], { stopReason: 'cancelled' })
    },
    refused: (h) => h.agent.fail(h.prompts[1], -32602, 'Invalid prompt'),
    unreadable: (h) => h.agent.reply(h.prompts[1], { stopReason: 7 }),
    'torn down': (h) => h.turns.end('connection lost')
  }
  const progress: ((h: Harness) => void)[] = [
    () => {},
    (h) => h.reply(' more'),
    (h) => h.usage(),
    (h) => h.toolCall(),
    (h) => h.toolDone(),
    (h) => h.reply('Next reply'),
    (h) => h.usage()
  ]

  it.each(Object.keys(endings))(
    'settles each message once and goes idle when %s at any point',
    async (ending) => {
      for (let reached = 1; reached <= progress.length; reached += 1) {
        const h = await createAgyHarness()
        h.send('m1', 'first question')
        await tick()
        h.reply('Reply')
        await tick()
        h.send('m2', 'follow-up')
        await tick()
        for (const step of progress.slice(0, reached)) {
          step(h)
        }
        await tick()
        endings[ending]!(h)
        await tick()

        const label = `${ending} after ${reached}`
        expect(h.turns.running, label).toBe(false)
        expect(
          h.settlements.map(({ clientMessageId }) => clientMessageId),
          label
        ).toEqual(['m1', 'm2'])
        const released = reached > 5
        // Only an answer shows the agent read the message; a Stop may come first.
        const joined = 'answeredInTurn' in h.settlements[1]! && h.settlements[1].answeredInTurn
        expect(Boolean(joined), label).toBe(ending === 'answered' && !released)
        const ended = h.endedTurns()
        if (ending !== 'torn down') {
          expect(ended, label).toEqual(released || ending === 'unreadable' ? ['m1', 'm2'] : ['m1'])
        }
      }
    }
  )
})
