import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { ACP_STREAMING_STEP_HOLD_MS } from './acp-pending-steers'
import { AcpStructuredTurns } from './acp-structured-turns'
import type { AcpDispatchSettlement } from './acp-turn-dispatch-contract'

const PROVIDER_SESSION_ID = 'acp-sess-1'
const disposals: (() => void)[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dispose of disposals.splice(0)) {
    dispose()
  }
})

/** agy as observed: a prompt that overlaps a streaming model step is answered at once, and the
 *  step's remaining text then arrives under a new message id. */
async function createHarness() {
  const agent = new AcpScriptedAgent()
  const prompts: FakeFrame[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: PROVIDER_SESSION_ID }))
  let streamId = 1
  agent.on('session/prompt', (frame) => {
    prompts.push(frame)
    if (prompts.length > 1) {
      agent.reply(prompts.at(-2)!, { stopReason: 'end_turn' })
      streamId += 2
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
    update({ sessionUpdate, messageId: `m:s${streamId}`, content: { type: 'text', text } })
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

describe('AcpStructuredTurns concurrent prompt steering during a streaming model step', () => {
  it('keeps a streaming reply whole and in its own turn when a message is sent mid-reply', async () => {
    const h = await createHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('The answer starts here')
    await tick()

    h.send('m2', 'follow-up')
    await tick()
    // The follow-up waits: overlapping the prompt now would split the reply around it.
    expect(h.prompts).toHaveLength(1)
    expect(h.turns.holdsSteers).toBe(true)

    h.reply(' and ends here.')
    h.usage()
    await tick()
    expect(h.prompts).toHaveLength(2)

    h.reply('Follow-up answer.')
    h.usage()
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()

    expect(h.replies()).toEqual([
      { text: 'The answer starts here and ends here.', turn: 'm1' },
      { text: 'Follow-up answer.', turn: 'm2' }
    ])
    expect(h.settlements.map(({ clientMessageId }) => clientMessageId)).toEqual(['m1', 'm2'])
    expect(h.turns.running).toBe(false)
  })

  it('holds a steer through streamed reasoning and releases it when the step requests a tool', async () => {
    const h = await createHarness()
    h.send('m1', 'first question')
    await tick()
    h.thought('Thinking about it')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    expect(h.prompts).toHaveLength(1)

    h.toolCall()
    await tick()
    expect(h.prompts).toHaveLength(2)
  })

  it('releases a held steer at a step end that arrives in one read with the next step', async () => {
    const h = await createHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('First step.')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    expect(h.prompts).toHaveLength(1)

    h.usage()
    h.thought('Next step')
    await tick()
    expect(h.prompts).toHaveLength(2)
  })

  it('sends a held steer as the next prompt when the streaming turn ends without reporting usage', async () => {
    const h = await createHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('Done.')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    expect(h.prompts).toHaveLength(1)

    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await tick()
    expect(h.prompts).toHaveLength(2)
    expect(h.replies()).toEqual([{ text: 'Done.', turn: 'm1' }])
  })

  it('releases a held steer after the step stays silent without reporting usage', async () => {
    const h = await createHarness()
    h.send('m1', 'first question')
    await tick()
    // A frozen clock from the last update on, so the hold is exactly its cap.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    h.reply('Started a server in the background.')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    expect(h.prompts).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(ACP_STREAMING_STEP_HOLD_MS - 1)
    expect(h.prompts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    vi.useRealTimers()
    await tick()
    expect(h.prompts).toHaveLength(2)
  })

  it('withdraws a steer held for a streaming step on Stop without sending it', async () => {
    const h = await createHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('Still answering')
    await tick()
    h.send('m2', 'follow-up')
    await tick()

    h.turns.stop(Date.now())
    h.usage()
    await tick()
    expect(h.prompts).toHaveLength(1)
    expect(h.settlements).toContainEqual(
      expect.objectContaining({ clientMessageId: 'm2', state: 'rejected' })
    )
  })
})
