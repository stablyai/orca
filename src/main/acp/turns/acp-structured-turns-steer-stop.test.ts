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

  it.each([[['m2']], [['m2', 'm3', 'm4']]])(
    'the newest answering first waits for the reply, then settles once (%j)',
    async (ids) => {
      const h = await stopWithWaiting(ids)
      h.agent.reply(h.prompts.at(-1)!, { stopReason: 'cancelled' })
      await tick()
      expect(h.turns.running).toBe(true)
      expect(h.settled()).toEqual({ m1: 'sent' })

      h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
      await tick()
      expect(h.cancels()).toBe(0)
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

  it('a reply whose end_turn was held ends with the Stop once the newest answers', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    h.send('m3', 'message m3')
    await tick()
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[2]!, { stopReason: 'cancelled' })
    await tick()
    expectAllStopped(h, ['m2', 'm3'])
  })

  it('the last waiting message refused after the reply ended clears the Stop', async () => {
    const h = await stopWithWaiting(['m2'])
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    h.agent.fail(h.prompts[1]!, -32602, 'Invalid prompt')
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'rejected' })
    expect(h.turns.running).toBe(false)
    expect(h.turns.stopped).toBe(false)
  })

  it('a refused waiting message is rejected; the rest settle not answered', async () => {
    const h = await stopWithWaiting(['m2', 'm3', 'm4'])
    h.agent.fail(h.prompts[2]!, -32602, 'Invalid prompt')
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[3]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m3: 'rejected', m2: STOPPED, m4: STOPPED })
    expect(h.turns.running).toBe(false)
  })

  it('an unreadable answer from the newest still settles every message once', async () => {
    const h = await stopWithWaiting(['m2', 'm3'])
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    h.agent.reply(h.prompts[2]!, { stopReason: 7 })
    await tick()
    expectAllStopped(h, ['m2', 'm3'])
  })

  it('a reply that fails after Stop still waits for the newest', async () => {
    const h = await stopWithWaiting(['m2'])
    h.agent.fail(h.prompts[0]!, -32603, 'Internal error')
    await tick()
    expect(h.turns.running).toBe(true)
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    await tick()
    expect(h.settled()).toEqual({ m1: 'sent', m2: STOPPED })
    expect(h.turns.running).toBe(false)
    expect(h.turns.stopped).toBe(false)
  })

  it('a Stop wins over a permission change sent before it', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.turns.interruptForPermissionTransition()
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    await tick()

    expectAllStopped(h, ['m2'])
  })

  it('a close marks them not answered without naming Stop', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.turns.stop(5_000, 'close')
    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'not answered (close)' })
  })

  it('a message read before Stop but not yet released gets no marker', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.usage()
    h.reply('Reading m2.')
    await tick()
    // agy read m2, but m1 has not answered, so m2 still waits.
    expect(h.turns.heldSends).toContain('m2')
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'sent' })
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.turns.running).toBe(false)
  })

  it('output after Stop does not count as reading a message', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.turns.stop(5_000)
    h.usage()
    h.reply('Late output.')
    await tick()
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: STOPPED })
    expect(h.endedTurns()).toEqual(['m1'])
  })

  it('output after Stop ends a held reply and sends the cancel again, once', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    // agy answered m1 at once; its end_turn is held while the reply streams.
    expect(h.endedTurns()).toEqual([])
    h.turns.stop(5_000)
    h.usage()
    h.reply('Reading m2.')
    await tick()
    // Stop's cancel may have landed before agy took m2 in; it goes again.
    expect(h.cancels()).toBe(1)
    expect(h.endedTurns()).toEqual(['m1'])
    h.reply(' More.')
    h.usage()
    h.reply('Still going.')
    await tick()
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.cancels()).toBe(1)
    expect(h.settled()).toEqual({ m1: 'sent', m2: STOPPED })
    expect(h.turns.running).toBe(false)
    expect(h.turns.stopped).toBe(false)
  })

  it('a message read before Stop keeps its turn and gets no marker', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.usage()
    h.reply('Reading m2.')
    await tick()
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[1]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'sent' })
    expect(h.endedTurns()).toEqual(['m1', 'm2'])
  })
})
