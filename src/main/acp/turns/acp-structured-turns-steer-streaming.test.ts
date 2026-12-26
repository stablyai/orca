import { afterEach, describe, expect, it } from 'vitest'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)

describe('a message sent while agy is replying', () => {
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
        // The step it missed ends (3) with its own tool call (4, 5); the next output (6) read it.
        const released = reached > 5
        const notAnswered = 'notAnswered' in h.settlements[1]! && h.settlements[1].notAnswered
        expect(notAnswered, label).toBe(ending === 'stopped' && !released && 'stop')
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

  // A worker's mail counted as read at its own worker_done call starts no follow-up (#80128).
  it('stays unread at the tool call of a step that was already being composed', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first job')
    await tick()
    h.usage()
    h.toolCall('work')
    h.toolDone('work')
    await tick()
    h.send('m2', 'second job')
    await tick()
    h.usage()
    h.toolCall('report')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m2'])

    h.toolDone('report')
    h.thought('New work.')
    await tick()
    expect(h.turns.heldSends.size).toBe(0)
    expect(h.endedTurns()).toEqual(['m1'])
  })
})
