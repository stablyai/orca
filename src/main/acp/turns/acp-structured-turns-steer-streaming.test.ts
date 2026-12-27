import { afterEach, describe, expect, it } from 'vitest'
import { acpInitializedDialect } from '../acp-dialects/acp-steering-dialect'
import { DROID_ACP_DIALECT } from '../acp-dialects/droid-dialect'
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

describe('an agent that answers overlapping prompts only together', () => {
  it('ends the running turn at the read point, so the steer is answered in its own turn', async () => {
    const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
    h.send('m1', 'write an essay')
    await tick()
    h.replyAs('a', 'Essay.')
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    h.usage()
    h.replyAs('b', 'STEERED')
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])

    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1', 'm2'])
    expect(h.replies()).toEqual([
      { text: 'Essay.', turn: 'm1' },
      { text: 'STEERED', turn: 'm2' }
    ])
    expect(h.turns.running).toBe(false)
  })

  it('keeps the running turn open until the agent streams after a steer it may still refuse', async () => {
    const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
    h.send('m1', 'write an essay')
    await tick()
    h.replyAs('a', 'Essay.')
    h.usage()
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    expect(h.endedTurns()).toEqual([])

    h.agent.fail(h.prompts[1]!, -32602, 'Invalid prompt')
    await tick()
    expect(h.endedTurns()).toEqual([])
    expect(h.turns.running).toBe(true)
    h.replyAs('a', ' More essay.')
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.replies()).toEqual([{ text: 'Essay. More essay.', turn: 'm1' }])
  })

  // Droid 1.33-1.42 streams its refusal without a message id, then goes on with the running prompt.
  it('keeps the running turn open when Droid refuses the only steer', async () => {
    const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
    h.send('m1', 'run the steps')
    await tick()
    h.replyAs('a', 'Step 1.')
    h.usage()
    h.toolCall('step-1')
    await tick()
    h.send('m2', 'an image Droid cannot read')
    await tick()
    h.toolDone('step-1')
    h.reply('Your queued message was not sent.')
    h.agent.fail(h.prompts[1]!, -32603, 'Your queued message was not sent')
    await tick()
    expect(h.endedTurns()).toEqual([])
    expect(h.turns.running).toBe(true)

    h.replyAs('b', 'ALL DONE.')
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.failedEndings()).toBe(0)
    expect(h.replies().at(-1)).toEqual({ text: 'ALL DONE.', turn: 'm1' })
    expect(h.turns.running).toBe(false)
  })

  it.each(['before the reply', 'before the answer', 'after the answer'])(
    'keeps the first steer running when the second is refused %s',
    async (order) => {
      const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
      h.send('m1', 'write an essay')
      await tick()
      h.replyAs('a', 'Essay.')
      await tick()
      h.send('m2', 'reply STEERED')
      h.send('m3', 'an image Droid cannot read')
      await tick()
      h.usage()
      const steps = [
        () => h.replyAs('b', 'STEERED'),
        () => h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
      ]
      const at = ['before the reply', 'before the answer', 'after the answer'].indexOf(order)
      steps.splice(at, 0, () => {
        h.reply('Your queued message was not sent.')
        h.agent.fail(h.prompts[2]!, -32603, 'Your queued message was not sent')
      })
      for (const step of steps) {
        step()
        await tick()
      }
      expect(h.replies()).toContainEqual({ text: 'STEERED', turn: 'm2' })
      expect(h.failedEndings()).toBe(0)
      expect(h.endedTurns()).toEqual(['m1', 'm2'])
      expect(h.turns.running).toBe(false)
    }
  )

  it('sends no overlapping prompt to a build that does not advertise it', async () => {
    const advertised = { _meta: { factory: { promptWhileRunning: true } } }
    expect(
      acpInitializedDialect(DROID_ACP_DIALECT, {
        protocolVersion: 1,
        agentCapabilities: advertised
      })
    ).toBe(DROID_ACP_DIALECT)
    const dialect = acpInitializedDialect(DROID_ACP_DIALECT, {
      protocolVersion: 1,
      agentCapabilities: { _meta: { factory: { modelsList: true } } }
    })
    const h = await createAgyHarness({ answersEarlier: false, dialect })
    h.send('m1', 'write an essay')
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    expect(h.prompts).toHaveLength(1)
  })

  it('keeps the running turn open at a tool call of the step the steer missed', async () => {
    const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
    h.send('m1', 'write an essay')
    await tick()
    h.replyAs('a', 'Essay.')
    h.usage()
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    h.toolCall('report')
    await tick()
    expect(h.endedTurns()).toEqual([])

    h.toolDone('report')
    h.replyAs('b', 'STEERED')
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
  })
})
