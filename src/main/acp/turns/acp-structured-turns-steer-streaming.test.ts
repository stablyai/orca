import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import {
  AcpScriptedAgent,
  type FakeFrame,
  tick
} from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionTransitionStep } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { AcpStructuredTurns } from './acp-structured-turns'
import type { AcpDispatchSettlement } from './acp-turn-dispatch-contract'

const PROVIDER_SESSION_ID = 'acp-sess-1'
const disposals: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposals.splice(0)) {
    dispose()
  }
})

/** agy as observed: a prompt that overlaps a running one has the running one answered at once, and
 *  the step in flight goes on streaming. */
async function createHarness() {
  const agent = new AcpScriptedAgent()
  const prompts: FakeFrame[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: PROVIDER_SESSION_ID }))
  agent.on('session/prompt', (frame) => {
    prompts.push(frame)
    if (prompts.length > 1) {
      agent.reply(prompts.at(-2)!, { stopReason: 'end_turn' })
    }
  })
  const child = new FakeAcpChild(
    { command: 'agy', args: ['acp'], cwd: '/tmp' },
    { concurrentPrompts: true },
    agent
  )
  await child.start({ cwd: '/tmp', mcpServers: [] })

  const steps: StructuredAgentSessionTransitionStep[] = []
  const settlements: AcpDispatchSettlement[] = []
  let clock = 1_000
  let turns!: AcpStructuredTurns
  const lane = new AcpStructuredLane({
    sink: {
      tryAppendTransition: (transition) => {
        steps.push(...transition.steps)
        transition.onPublished?.()
        return { accepted: true }
      }
    },
    sessionId: 'sess-1',
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'gen-1',
    providerSessionId: PROVIDER_SESSION_ID,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    now: () => ++clock,
    onInputAccepted: (clientMessageId) => turns.accept(clientMessageId),
    onFailed: (reason) => {
      throw new Error(`lane failed unexpectedly: ${reason}`)
    }
  })
  child.subscribe((event) => lane.apply(lane.translator.sessionEvent(event, ++clock)))
  turns = new AcpStructuredTurns({
    connection: child,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    lane,
    agentName: 'Antigravity',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    now: () => ++clock,
    settle: (settlement) => settlements.push(settlement),
    sessionLost: (error) => {
      throw error
    }
  })
  disposals.push(() => {
    turns.end('test over')
    lane.dispose()
    agent.close()
  })

  const update = (body: Record<string, unknown>): void =>
    agent.notify('session/update', { sessionId: PROVIDER_SESSION_ID, update: body })
  const chunk = (sessionUpdate: string, text: string): void =>
    update({ sessionUpdate, content: { type: 'text', text } })
  return {
    agent,
    turns,
    prompts,
    settlements,
    send: (clientMessageId: string, text: string) =>
      turns.dispatch(
        { clientMessageId, prompt: [{ type: 'text', text }], requestedAt: ++clock },
        'steer'
      ),
    reply: (text: string) => chunk('agent_message_chunk', text),
    thought: (text: string) => chunk('agent_thought_chunk', text),
    usage: () => update({ sessionUpdate: 'usage_update', used: 1_000, size: 1_048_576 }),
    toolCall: () =>
      update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'ls', status: 'pending' }),
    toolDone: () =>
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' }),
    notify: (params: Record<string, unknown>, text: string) =>
      lane.apply(
        lane.translator.notification(
          'session/update',
          {
            sessionId: PROVIDER_SESSION_ID,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
            ...params
          },
          ++clock
        )
      ),
    endedTurns: () =>
      steps.flatMap((step) =>
        step.kind === 'settlement' &&
        step.resolution.kind === 'timeline-settlement' &&
        step.resolution.ending &&
        step.resolution.ending.turns !== 'running'
          ? step.resolution.ending.turns.map(
              (turn) => decodeURIComponent(JSON.stringify(turn)).match(/prompt:(m\d)/)?.[1]
            )
          : []
      ),
    /** Each assistant message's latest text, in first-written order, with its turn. */
    replies: () => {
      lane.flush()
      const rows = new Map<string, { text: string; turn: string }>()
      for (const step of steps) {
        if (
          step.kind !== 'item' ||
          step.resolution.kind !== 'text-snapshot' ||
          step.resolution.body.role !== 'assistant'
        ) {
          continue
        }
        const scope = step.options.turnScope
        // The turn key nests the prompt id, so it is encoded twice.
        const turn =
          scope.kind === 'turn' ? decodeURIComponent(decodeURIComponent(scope.turnItemId)) : ''
        rows.set(JSON.stringify(step.resolution.identity), {
          text: step.resolution.body.blocks
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join(''),
          turn: turn.split('prompt:').at(-1) ?? ''
        })
      }
      return [...rows.values()]
    }
  }
}

describe('a message sent while agy is replying', () => {
  it('is sent at once and starts its turn at the next reply, leaving the one in flight whole', async () => {
    const h = await createHarness()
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
    const h = await createHarness()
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
    const h = await createHarness()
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

  type Harness = Awaited<ReturnType<typeof createHarness>>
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
        const h = await createHarness()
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
        const { answeredInTurn } = h.settlements[1] as { answeredInTurn?: unknown }
        expect(answeredInTurn !== undefined, label).toBe(ending === 'answered' && !released)
        const ended = h.endedTurns()
        if (ending !== 'torn down') {
          expect(ended, label).toEqual(released || ending === 'unreadable' ? ['m1', 'm2'] : ['m1'])
        }
      }
    }
  )
})
