import { afterEach, describe, expect, it } from 'vitest'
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

  it.each([false, true])(
    'ends the turn at a usage limit agy reports without answering the messages sent behind it (background command running: %s)',
    async (command) => {
      const h = await createAgyHarness()
      h.send('m1', 'first question')
      await tick()
      if (command) {
        h.usage()
        h.toolCall()
        await tick()
      }
      h.send('m2', 'message m2')
      h.send('m3', 'message m3')
      await tick()
      h.replyAs('step-3', '\n\u26a0 You have exhausted your quota on this model.\n')
      await tick()
      expect(h.turns.running).toBe(false)
      expect(h.endedTurns()).toEqual(['m1'])
      expect(h.settled()).toEqual({ m1: 'sent', m2: 'in m1', m3: 'in m1' })

      // agy answers the last one only once the next prompt arrives.
      h.send('m4', 'continue')
      await tick()
      h.reply('Going on.')
      h.agent.reply(h.prompts[3]!, { stopReason: 'end_turn' })
      await tick()
      expect(h.replies()).toEqual([{ text: 'Going on.', turn: 'm4' }])
      expect(h.endedTurns()).toEqual(['m1', 'm4'])
    }
  )

  it('ends the turn at any failure agy reports without answering the message behind it, but not at its retry', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.reply('\n\u26a0 Model produced invalid output.\n')
    await tick()
    expect(h.turns.running).toBe(true)

    h.replyAs('step-3', '\n\u26a0 PERMISSION_DENIED (code 403): Not allowed.\n')
    await tick()
    expect(h.turns.running).toBe(false)
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'in m1' })
  })

  it('ends the turn a message opened when a broken reply looked like its answer and the retry hits the limit', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.usage()
    h.toolCall()
    await tick()
    h.send('m2', 'message m2')
    await tick()
    h.replyAs('step-5', 'I will')
    await tick()
    const limit = '\n\u26a0 You have exhausted your quota on this model.\n'
    // In one read, the reply goes on after the line, so it was text and the turn stays open.
    h.agent.stdout.cork()
    h.replyAs('step-6', limit)
    h.replyAs('step-7', 'More')
    h.agent.stdout.uncork()
    await tick()
    h.replyAs('step-7', ' text')
    await tick()
    expect(h.turns.running).toBe(true)
    expect(h.replies().at(-1)?.text).toBe('More text')

    h.replyAs('step-9', limit)
    await tick()
    expect(h.turns.running).toBe(false)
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
})
