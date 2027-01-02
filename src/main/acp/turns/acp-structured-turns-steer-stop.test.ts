import { afterEach, describe, expect, it } from 'vitest'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)

type Harness = Awaited<ReturnType<typeof createAgyHarness>>
const STOPPED = 'not answered (stop)'

/** m1 replying, `ids` sent while it streams, then Stop; every answer is left to the test. */
async function stopWithWaiting(ids: string[]): Promise<Harness> {
  const h = await createAgyHarness({ answersEarlier: false })
  h.send('m1', 'first question')
  await tick()
  h.reply('The answer')
  await tick()
  for (const id of ids) {
    h.send(id, `message ${id}`)
    await tick()
  }
  h.turns.stop(5_000)
  return h
}

function expectAllStopped(h: Harness, ids: string[]): void {
  expect(h.settled()).toEqual(
    Object.fromEntries([['m1', 'sent'], ...ids.map((id) => [id, STOPPED])])
  )
  expect(h.settlements).toHaveLength(ids.length + 1)
  // No waiting message, the first included, gets a turn of its own.
  expect(h.endedTurns()).toEqual(['m1'])
  expect(h.turns.running).toBe(false)
  expect(h.turns.stopped).toBe(false)
}

describe('Stop with messages waiting to be read', () => {
  it.each([[['m2']], [['m2', 'm3', 'm4']]])(
    'the reply answering first re-issues the cancel and waits for the newest (%j)',
    async (ids) => {
      const h = await stopWithWaiting(ids)
      h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
      await tick()
      // Stop's cancel may land before agy takes a message in; it is sent again.
      expect(h.cancels()).toBe(1)
      expect(h.settled()).toEqual({ m1: 'sent' })
      expect(h.turns.running).toBe(true)
      expect(h.turns.stopped).toBe(true)

      for (const frame of h.prompts.slice(1, -1)) {
        h.agent.reply(frame, { stopReason: 'end_turn' })
      }
      await tick()
      expect(h.turns.running).toBe(true)
      h.agent.reply(h.prompts.at(-1)!, { stopReason: 'cancelled' })
      await tick()
      expectAllStopped(h, ids)
    }
  )

  it('keeps the Stop marker only on confirmed unread steers when the connection drops', async () => {
    const h = await stopWithWaiting(['m2', 'm3'])
    h.agent.reply(h.prompts[2]!, { stopReason: 'cancelled' })
    await tick()
    h.turns.end('connection lost')

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'unknown', m3: STOPPED })
  })
})
