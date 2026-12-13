import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)

type Harness = Awaited<ReturnType<typeof createAgyHarness>>

/** m1 replying, then each of `ids` sent while it streams. */
async function sendWhileReplying(h: Harness, ids: string[]): Promise<void> {
  h.send('m1', 'first question')
  await tick()
  h.reply('The answer')
  await tick()
  for (const id of ids) {
    h.send(id, `message ${id}`)
    await tick()
  }
}

/** The reply in flight ends and the agent's next step begins: it has read every waiting message. */
async function reachReadPoint(h: Harness): Promise<void> {
  h.reply(' in full.')
  h.usage()
  await tick()
  h.reply('One answer to all.')
  await tick()
}

describe('several messages sent while agy is replying', () => {
  it.each([[['m2', 'm3']], [['m2', 'm3', 'm4']]])(
    'all go out at once and share one turn that the last one ends (%j)',
    async (ids) => {
      const h = await createAgyHarness()
      await sendWhileReplying(h, ids)
      expect(h.prompts).toHaveLength(ids.length + 1)
      expect([...h.turns.heldSends]).toEqual(expect.arrayContaining(ids))

      await reachReadPoint(h)
      // The first message's turn opening accepts it; the rest join that turn.
      expect(h.turns.heldSends.size).toBe(0)
      h.usage()
      h.agent.reply(h.prompts.at(-1)!, { stopReason: 'end_turn' })
      await tick()

      expect(h.replies()).toEqual([
        { text: 'The answer in full.', turn: 'm1' },
        { text: 'One answer to all.', turn: 'm2' }
      ])
      expect(h.endedTurns()).toEqual(['m1', 'm2'])
      expect(h.settled()).toEqual(
        Object.fromEntries([['m1', 'sent'], ...ids.map((id, i) => [id, i ? 'in m2' : 'sent'])])
      )
      expect(h.turns.running).toBe(false)
    }
  )

  it('ends the shared turn when the last message fails after the agent read them', async () => {
    const h = await createAgyHarness()
    await sendWhileReplying(h, ['m2', 'm3'])
    await reachReadPoint(h)
    h.agent.fail(h.prompts.at(-1)!, -32602, 'Invalid prompt')
    await tick()

    expect(h.endedTurns()).toEqual(['m1', 'm2'])
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'sent', m3: 'in m2' })
    expect(h.turns.running).toBe(false)
  })

  it('keeps a read message sent when the agent later refuses it, and its late answers change nothing', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2', 'm3', 'm4'])
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    await reachReadPoint(h)
    h.agent.fail(h.prompts[2]!, -32602, 'Invalid prompt')
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.running).toBe(true)
    expect(h.endedTurns()).toEqual(['m1'])

    h.agent.reply(h.prompts[3]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1', 'm2'])
    expect(h.settled()).toEqual({
      m1: 'sent',
      m2: 'sent',
      m3: 'in m2',
      m4: 'in m2'
    })
  })

  it('a refused earlier message leaves the others waiting for the read point', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2', 'm3'])
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    h.agent.fail(h.prompts[1]!, -32602, 'Invalid prompt')
    await tick()
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'rejected' })
    expect([...h.turns.heldSends]).toEqual(['m3'])

    await reachReadPoint(h)
    expect(h.endedTurns()).toEqual(['m1'])
    h.agent.reply(h.prompts[2]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1', 'm3'])
    expect(h.replies().at(-1)).toEqual({
      text: 'One answer to all.',
      turn: 'm3'
    })
  })

  it('a refused last message lets the one before it, already answered, join the running turn', async () => {
    const h = await createAgyHarness()
    await sendWhileReplying(h, ['m2', 'm3'])
    h.agent.fail(h.prompts[2]!, -32602, 'Invalid prompt')
    await tick()

    expect(h.settled()).toEqual({ m3: 'rejected', m2: 'in m1', m1: 'sent' })
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.turns.running).toBe(false)
  })

  it('a message sent later never pushes the read point back', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.usage()
    h.toolCall()
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    h.toolDone()
    await tick()
    // The agent is generating again: armed afresh, this message alone would wait out the step.
    h.send('m3', 'another')
    await tick()
    expect([...h.turns.heldSends]).toEqual(expect.arrayContaining(['m2', 'm3']))

    h.reply('One answer to all.')
    await tick()
    expect(h.turns.heldSends.size).toBe(0)
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'sent', m3: 'in m2' })
  })

  it('a message sent past the read point, before the running answer, does not hold that answer', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2'])
    await reachReadPoint(h)
    expect(h.endedTurns()).toEqual([])
    h.send('m3', 'message m3')
    await tick()
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'sent', m3: 'in m2' })
  })

  it('a message sent after every waiting one was refused sets its own read point', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first question')
    await tick()
    h.usage()
    h.toolCall()
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    h.toolDone()
    h.agent.fail(h.prompts[1]!, -32602, 'Invalid prompt')
    await tick()
    // The agent is generating again, so this message alone waits out the step in progress.
    h.send('m3', 'another')
    await tick()
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    h.reply('Still the first answer.')
    await tick()
    expect(h.endedTurns()).toEqual([])

    h.usage()
    h.reply('The answer to m3.')
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'rejected', m3: 'sent' })
  })

  it('sends messages that waited behind an answered one in order, as soon as it can', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2'])
    h.agent.reply(h.prompts[1]!, { stopReason: 'max_tokens' })
    await tick()
    h.send('m3', 'message m3')
    h.send('m4', 'message m4')
    await tick()
    expect(h.prompts).toHaveLength(2)

    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    const texts = h.prompts.map(
      (frame) => JSON.stringify(frame.params).match(/"text":"([^"]*)"/)?.[1]
    )
    expect(texts).toEqual(['first question', 'message m2', 'message m3', 'message m4'])
    expect(h.endedTurns()).toEqual(['m1', 'm2'])
  })

  it('rejects a blocked queued second message without sending it and still sends the next', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2'])
    h.agent.reply(h.prompts[1]!, { stopReason: 'max_tokens' })
    await tick()
    h.send('m3', 'message m3')
    h.send('m4', 'blocked m4', {
      rejectBeforeStart: () => agentSessionFailureFact('cancelled', { neverReachedAgent: true })
    })
    h.send('m5', 'message m5')
    await tick()
    expect(h.prompts).toHaveLength(2)

    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    const texts = h.prompts.map(
      (frame) => JSON.stringify(frame.params).match(/"text":"([^"]*)"/)?.[1]
    )
    expect(texts).toEqual(['first question', 'message m2', 'message m3', 'message m5'])
    expect(h.settled()).toMatchObject({ m1: 'sent', m2: 'sent', m4: 'rejected' })
    expect(h.endedTurns()).toEqual(['m1', 'm2'])
  })

  it('stops a queued second message before it reaches the wire while settling the in-flight steer', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2'])
    h.agent.reply(h.prompts[1]!, { stopReason: 'max_tokens' })
    await tick()
    h.send('m3', 'queued m3')
    await tick()
    expect(h.prompts).toHaveLength(2)

    expect(h.turns.stop(5_000)).toBe(true)
    expect(h.settled()).toMatchObject({ m3: 'rejected' })

    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    await tick()
    expect(h.prompts).toHaveLength(2)
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'not answered (stop)', m3: 'rejected' })
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.turns.running).toBe(false)
  })
})

describe('Stop with several messages waiting', () => {
  it('after the reply was answered, keeps every message where sent, not answered', async () => {
    const h = await createAgyHarness()
    await sendWhileReplying(h, ['m2', 'm3'])
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[2]!, { stopReason: 'cancelled' })
    await tick()

    const stopped = 'not answered (stop)'
    expect(h.settled()).toEqual({ m1: 'sent', m2: stopped, m3: stopped })
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.turns.heldSends.size).toBe(0)
    expect(h.turns.running).toBe(false)
  })

  it('before the reply was answered, opens no turn for a waiting message and cancels once', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2', 'm3', 'm4'])
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.cancels()).toBe(1)
    expect(h.settled()).toEqual({ m1: 'sent' })

    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[2]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.running).toBe(true)
    h.agent.reply(h.prompts[3]!, { stopReason: 'cancelled' })
    await tick()

    const stopped = 'not answered (stop)'
    expect(h.settled()).toEqual({ m1: 'sent', m2: stopped, m3: stopped, m4: stopped })
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.cancels()).toBe(1)
    expect(h.turns.running).toBe(false)
  })

  it('a late answer after Stop does not touch the next message', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    await sendWhileReplying(h, ['m2', 'm3'])
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    h.turns.stop(5_000)
    h.agent.reply(h.prompts[2]!, { stopReason: 'cancelled' })
    await tick()
    expect(h.turns.running).toBe(false)

    h.send('m5', 'next question')
    await tick()
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.running).toBe(true)
    expect(h.endedTurns()).toEqual(['m1'])

    h.agent.reply(h.prompts[3]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1', 'm5'])
    expect(h.turns.running).toBe(false)
  })

  it.each(['before', 'after'])(
    'a permission change %s the reply was answered cancels the group once',
    async (order) => {
      const h = await createAgyHarness({ answersEarlier: false })
      await sendWhileReplying(h, ['m2', 'm3'])
      if (order === 'after') {
        h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
        await tick()
      }
      h.turns.interruptForPermissionTransition()
      await tick()
      if (order === 'before') {
        h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
        await tick()
      }
      h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
      h.agent.reply(h.prompts[2]!, { stopReason: 'cancelled' })
      await tick()

      expect(h.turns.running).toBe(false)
      expect(h.settled()).toMatchObject({ m1: 'sent', m2: 'sent', m3: 'sent' })
      expect(h.cancels()).toBeLessThanOrEqual(2)
    }
  )
})
