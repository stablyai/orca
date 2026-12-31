import { afterEach, describe, expect, it } from 'vitest'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { AcpSteerReadPoint } from './acp-steer-read-point'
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

  it('stays unread through a background-wakeup report step and releases on the next step', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first job')
    await tick()
    h.usage()
    h.toolCall('bg')
    h.reply('Waiting for background command.')
    h.usage()
    await tick()

    h.toolDone('bg')
    await tick()
    h.send('m2', 'second job')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m2'])
    h.usage()
    h.toolCall('report')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m2'])

    h.toolDone('report')
    h.thought('Second job.')
    await tick()
    expect(h.turns.heldSends.size).toBe(0)
    expect(h.endedTurns()).toEqual(['m1'])
  })

  it('stays unread when a prior-step background call finishes mid-step or via user_message_chunk', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first job')
    await tick()
    h.usage()
    h.toolCall('bg1')
    h.toolCall('bg2')
    h.reply('Waiting for both.')
    h.usage()
    await tick()

    h.reply('Still working.')
    h.toolDone('bg1')
    h.usage()
    await tick()
    h.send('m2', 'second job')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m2'])
    h.usage()
    h.reply('Handled m2.')
    h.usage()
    await tick()
    expect(h.turns.heldSends.size).toBe(0)

    h.agent.notify('session/update', {
      sessionId: 'acp-sess-1',
      update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'TIMER' } }
    })
    await tick()
    h.send('m3', 'third job')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m3'])
    h.usage()
    h.toolCall('report3')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m3'])
    h.toolDone('report3')
    h.reply('Handled m3.')
    await tick()
    expect(h.turns.heldSends.size).toBe(0)
    expect(h.endedTurns()).toEqual(['m1', 'm2'])

    // Background completion during a plan step also queues a wakeup step, and a late refusal after wakeup closure reopens the queue boundary.
    const point = new AcpSteerReadPoint()
    point.promptStarted()
    point.observe({ sessionUpdate: 'usage_update', used: 100, size: 1_048_576 })
    point.observe({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg3',
      title: 'bg3',
      status: 'pending'
    })
    point.observe({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg4',
      title: 'bg4',
      status: 'pending'
    })
    point.observe({ sessionUpdate: 'usage_update', used: 200, size: 1_048_576 })
    point.observe({
      sessionUpdate: 'plan',
      entries: [{ content: 'Report', priority: 'high', status: 'in_progress' }]
    })
    point.observe({ sessionUpdate: 'tool_call_update', toolCallId: 'bg3', status: 'completed' })
    point.steerSent(true)
    expect(
      point.observe({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Finishing plan.' }
      })
    ).toBe(false)
    point.observe({ sessionUpdate: 'usage_update', used: 300, size: 1_048_576 })
    expect(point.atQueueBoundary).toBe(false)
    point.observe({ sessionUpdate: 'usage_update', used: 400, size: 1_048_576 })
    point.cleared()
    point.restoreBoundaryAfterRefusal()
    expect(point.hasPriorStepRunningCall).toBe(true)
    expect(point.atQueueBoundary).toBe(true)
    // Prior-step completion while a newer tool call is running and streaming still defers its wakeup.
    point.observe({
      sessionUpdate: 'tool_call',
      toolCallId: 'live',
      title: 'live',
      status: 'pending'
    })
    point.observe({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Streaming.' }
    })
    point.observe({ sessionUpdate: 'tool_call_update', toolCallId: 'bg4', status: 'completed' })
    point.observe({ sessionUpdate: 'usage_update', used: 500, size: 1_048_576 })
    expect(point.atQueueBoundary).toBe(false)

    // Killing a prior-step background call (`status: 'failed'`) does not queue an extra wakeup step.
    const killPoint = new AcpSteerReadPoint()
    killPoint.promptStarted()
    killPoint.observe({ sessionUpdate: 'usage_update', used: 100, size: 1_048_576 })
    killPoint.observe({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg-kill',
      title: 'bg-kill',
      status: 'pending'
    })
    killPoint.observe({
      sessionUpdate: 'tool_call',
      toolCallId: 'timer',
      title: 'timer',
      status: 'pending'
    })
    killPoint.observe({ sessionUpdate: 'usage_update', used: 200, size: 1_048_576 })
    killPoint.observe({
      sessionUpdate: 'tool_call',
      toolCallId: 'kill-cmd',
      title: 'kill-cmd',
      status: 'in_progress'
    })
    killPoint.observe({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'kill-cmd',
      status: 'completed'
    })
    killPoint.observe({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-kill',
      status: 'failed'
    })
    killPoint.observe({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Killed command, waiting for timer.' }
    })
    killPoint.observe({ sessionUpdate: 'usage_update', used: 300, size: 1_048_576 })
    expect(killPoint.hasPriorStepRunningCall).toBe(true)
    expect(killPoint.atQueueBoundary).toBe(true)
    killPoint.steerSent(true)
    expect(killPoint.reached).toBe(true)
  })

  it('stays unread between text usage_update and its tool_call, while holding a second mail after an idle wake', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first job')
    await tick()
    h.reply('Starting the report now.')
    h.usage()
    await tick()

    h.send('m2', 'second job')
    await tick()
    h.toolCall('report')
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m2'])
    h.toolDone('report')
    h.reply('Done with m2.')
    h.usage()
    await tick()
    expect(h.turns.heldSends.size).toBe(0)

    h.send('m3', 'idle wake')
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.heldSends.size).toBe(0)
    h.send('m4', 'arrived during m3 step')
    h.agent.reply(h.prompts[2]!, { stopReason: 'end_turn' })
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m4'])
    h.usage()
    h.toolCall('m3-report')
    await tick()
    expect([...h.turns.heldSends]).toEqual(['m4'])
    h.toolDone('m3-report')
    h.reply('Done with m4.')
    h.usage()
    h.agent.reply(h.prompts[3]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.heldSends.size).toBe(0)
    expect(h.endedTurns()).toEqual(['m1', 'm2', 'm3', 'm4'])
  })
})
