import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import {
  AcpScriptedAgent,
  type FakeFrame,
  tick
} from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionTransitionStep } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { AcpStructuredTurns } from './acp-structured-turns'
import type { AcpDispatchSettlement, AcpSteerMode } from './acp-turn-dispatch-contract'

const SESSION_ID = 'sess-1'
const PROVIDER_SESSION_ID = 'acp-sess-1'
const CANCEL_STEER_DIALECT = { ...ANTIGRAVITY_ACP_DIALECT, promptSteers: undefined }

const harnesses: { lane: AcpStructuredLane; agent: AcpScriptedAgent }[] = []

afterEach(() => {
  for (const harness of harnesses.splice(0)) {
    harness.lane.dispose()
    harness.agent.close()
  }
})

async function createHarness(options: { promptSteers: boolean; dialect?: AcpDialect }) {
  const agent = new AcpScriptedAgent()
  const prompts: FakeFrame[] = []
  const cancels: FakeFrame[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: PROVIDER_SESSION_ID }))
  agent.on('session/prompt', (frame) => {
    prompts.push(frame)
  })
  agent.on('session/cancel', (frame) => {
    cancels.push(frame)
  })

  const child = new FakeAcpChild(
    { command: 'agy', args: ['acp'], cwd: '/tmp' },
    { concurrentPrompts: options.promptSteers },
    agent
  )
  await child.start({ cwd: '/tmp', mcpServers: [] })

  const steps: StructuredAgentSessionTransitionStep[] = []
  const trace: string[] = []
  const sink: ProviderTimelineSink = {
    tryAppendTransition: (transition) => {
      steps.push(...transition.steps)
      for (const row of endedTurnRows(transition.steps)) {
        trace.push(`end:${row.turnId}`)
      }
      transition.onPublished?.()
      return { accepted: true }
    }
  }

  let clock = 1_000
  const settlements: AcpDispatchSettlement[] = []
  const sessionLosses: Error[] = []
  const childWorkEvidence: AgentChildWorkEvidence[] = []
  const withdrawRequests = vi.fn()
  let turns!: AcpStructuredTurns

  const dialect =
    options.dialect ?? (options.promptSteers ? ANTIGRAVITY_ACP_DIALECT : CANCEL_STEER_DIALECT)

  const lane = new AcpStructuredLane({
    sink,
    sessionId: SESSION_ID,
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'gen-1',
    providerSessionId: PROVIDER_SESSION_ID,
    dialect,
    logger: createStructuredAgentSessionLogger(),
    now: () => ++clock,
    onInputAccepted: (clientMessageId) => turns.accept(clientMessageId),
    onChildWorkEvidence: (items) => childWorkEvidence.push(...items),
    onFailed: (reason) => {
      throw new Error(`lane failed unexpectedly: ${reason}`)
    }
  })

  child.subscribe((event) => {
    lane.apply(lane.translator.sessionEvent(event, ++clock))
  })

  turns = new AcpStructuredTurns({
    connection: child,
    withdrawRequests,
    withdrawPromptRequests: () => {},
    lane,
    agentName: 'Antigravity',
    dialect,
    now: () => ++clock,
    settle: (settlement) => {
      settlements.push(settlement)
      trace.push(
        `settle:${settlement.clientMessageId}:${'state' in settlement ? settlement.state : 'accepted'}`
      )
    },
    sessionLost: (error) => sessionLosses.push(error)
  })

  const harness = {
    agent,
    child,
    lane,
    turns,
    prompts,
    cancels,
    steps,
    trace,
    settlements,
    sessionLosses,
    childWorkEvidence,
    withdrawRequests,
    withdrawPromptRequests: () => {},
    send: (clientMessageId: string, text: string, mode: AcpSteerMode = 'mail') => {
      turns.dispatch(
        {
          clientMessageId,
          prompt: [{ type: 'text', text }],
          requestedAt: ++clock
        },
        mode
      )
    }
  }
  harnesses.push(harness)
  return harness
}

function endedTurnRows(steps: readonly StructuredAgentSessionTransitionStep[]) {
  return steps.flatMap((step) => {
    if (
      step.kind !== 'settlement' ||
      step.resolution.kind !== 'timeline-settlement' ||
      !step.resolution.ending ||
      step.resolution.ending.turns === 'running'
    ) {
      return []
    }
    const { end, turns } = step.resolution.ending
    return turns.map((identity) => ({
      turnId:
        identity.provider === 'legacy'
          ? decodeURIComponent(identity.recordId.split(':').at(-1) ?? '')
          : '',
      write: end
    }))
  })
}

describe('AcpStructuredTurns concurrent prompt steering', () => {
  it('settles a refused steer before active end_turn when both frames arrive in one stdout chunk', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'refused steer')
    await tick()
    expect(h.prompts).toHaveLength(2)

    const errorFrame = JSON.stringify({
      jsonrpc: '2.0',
      id: h.prompts[1].id,
      error: { code: -32602, message: 'Invalid prompt' }
    })
    const activeEndFrame = JSON.stringify({
      jsonrpc: '2.0',
      id: h.prompts[0].id,
      result: { stopReason: 'end_turn' }
    })
    h.agent.stdout.write(`${errorFrame}\n${activeEndFrame}\n`)
    await tick()

    expect(h.settlements).toContainEqual(
      expect.objectContaining({ clientMessageId: 'm2', state: 'rejected' })
    )
    expect(endedTurnRows(h.steps).map((row) => row.turnId)).toEqual(['prompt:m1'])
    expect(h.trace.indexOf('settle:m2:rejected')).toBeGreaterThan(-1)
    expect(h.trace.indexOf('settle:m2:rejected')).toBeLessThan(h.trace.indexOf('end:prompt:m1'))
    expect(h.turns.running).toBe(false)
  })

  it('settles with the read turn usage and keeps a received answer confirmed when billing is late', async () => {
    const usage = Promise.withResolvers<
      | { credit: number; promptTokens: number; completionTokens: number; totalTokens: number }
      | undefined
    >()
    const h = await createHarness({
      promptSteers: false,
      dialect: {
        ...CANCEL_STEER_DIALECT,
        turnUsage: () => usage.promise
      }
    })
    h.send('m1', 'first')
    await tick()
    expect(h.settlements).toHaveLength(1)
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.settlements).toHaveLength(1)
    expect(endedTurnRows(h.steps)).toEqual([])

    usage.resolve({ credit: 2, promptTokens: 5, completionTokens: 1, totalTokens: 6 })
    await tick()
    expect(h.settlements).toHaveLength(1)
    expect(endedTurnRows(h.steps)[0]?.write).toMatchObject({
      state: 'completed',
      outcome: 'success',
      turnUsage: { credit: 2, promptTokens: 5, completionTokens: 1, totalTokens: 6 }
    })
    expect(h.turns.running).toBe(false)
  })

  it('settles a received answer as confirmed when teardown races the billing read', async () => {
    const usage = Promise.withResolvers<
      | { credit: number; promptTokens: number; completionTokens: number; totalTokens: number }
      | undefined
    >()
    let signal: AbortSignal | undefined
    const h = await createHarness({
      promptSteers: false,
      dialect: {
        ...CANCEL_STEER_DIALECT,
        injectedPromptIdentity: true,
        turnUsage: (_id, _env, options) => {
          signal = options?.signal
          return usage.promise
        }
      }
    })
    h.send('m1', 'first')
    await tick()
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.settlements).toEqual([])

    h.turns.end('connection lost')
    expect(signal?.aborted).toBe(true)
    expect(h.settlements).toEqual([
      { clientMessageId: 'm1', providerIdentity: { provider: 'orca', clientMessageId: 'm1' } }
    ])
    expect(endedTurnRows(h.steps)[0]?.write).toMatchObject({
      state: 'completed',
      outcome: 'success'
    })

    usage.resolve(undefined)
    await tick()
    expect(h.settlements).toHaveLength(1)
    expect(endedTurnRows(h.steps)).toHaveLength(1)
  })

  it('bounds billing reads by the prompt send time rather than the submission time', async () => {
    const usage = Promise.withResolvers<undefined>()
    let since: number | undefined
    const h = await createHarness({
      promptSteers: false,
      dialect: {
        ...CANCEL_STEER_DIALECT,
        turnUsage: (_id, _env, options) => {
          since = options?.since
          return usage.promise
        }
      }
    })
    h.turns.dispatch(
      { clientMessageId: 'm1', prompt: [{ type: 'text', text: 'first' }], requestedAt: 1 },
      'mail'
    )
    await tick()
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(since).toBeGreaterThan(1)
    usage.resolve(undefined)
    await tick()
  })

  it('settles in-flight steers as unknown on teardown', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'in flight')
    h.send('m3', 'also in flight')
    await tick()

    h.turns.end('connection lost')

    expect(h.settlements).toContainEqual({
      clientMessageId: 'm2',
      state: 'unknown',
      reason: 'connection lost'
    })
    expect(h.settlements).toContainEqual({
      clientMessageId: 'm3',
      state: 'unknown',
      reason: 'connection lost'
    })
    expect(h.turns.running).toBe(false)
  })
})
