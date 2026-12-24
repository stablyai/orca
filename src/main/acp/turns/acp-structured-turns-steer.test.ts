import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import {
  ANTIGRAVITY_ACP_DIALECT,
  ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
} from '../acp-dialects/antigravity-dialect'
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
import { AcpAuthRequiredError } from '../transport/acp-errors'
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

function itemSteps(steps: readonly StructuredAgentSessionTransitionStep[]) {
  return steps.flatMap((step) => (step.kind === 'item' ? [step] : []))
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

function backgroundTaskBlocks(steps: readonly StructuredAgentSessionTransitionStep[]) {
  return itemSteps(steps).flatMap((step) => {
    const body = 'body' in step.resolution ? step.resolution.body : undefined
    return body?.kind === 'message' ? body.blocks.filter(isBackgroundTaskBlock) : []
  })
}

function assistantTextSteps(steps: readonly StructuredAgentSessionTransitionStep[]) {
  return itemSteps(steps).flatMap((step) => {
    if (step.resolution.kind !== 'text-snapshot' || step.resolution.body.role !== 'assistant') {
      return []
    }
    const text = step.resolution.body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('')
    return [{ text, turnScope: step.options.turnScope }]
  })
}

function promptText(frame: FakeFrame): string {
  if (typeof frame.params !== 'object' || frame.params === null || !('prompt' in frame.params)) {
    return ''
  }
  const { prompt } = frame.params
  if (!Array.isArray(prompt)) {
    return ''
  }
  return prompt
    .map((block) =>
      typeof block === 'object' &&
      block !== null &&
      'text' in block &&
      typeof block.text === 'string'
        ? block.text
        : ''
    )
    .join('')
}

/** The agent finishes the reply in flight and starts the next, which answers the steer. */
async function startNextReply(agent: AcpScriptedAgent): Promise<void> {
  const reply = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply' } }
  for (const update of [reply, { sessionUpdate: 'usage_update', used: 1, size: 2 }, reply]) {
    agent.notify('session/update', { sessionId: PROVIDER_SESSION_ID, update })
  }
  await tick()
}

describe('AcpStructuredTurns concurrent prompt steering', () => {
  it('steers in place without session/cancel, backgrounds running tools, and opens the steered turn before same-chunk updates', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'start background sleep')
    await tick()
    expect(h.prompts).toHaveLength(1)

    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-bg',
        kind: 'execute',
        title: 'sleep 12',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 12 && echo BG_DONE' }
      }
    })
    await tick()

    h.send('m2', 'status mail update')
    await tick()

    expect(h.prompts).toHaveLength(2)
    expect(h.cancels).toHaveLength(0)
    expect(h.turns.running).toBe(true)
    expect(h.turns.holdsSteers()).toBe(true)
    const pendingM2 = h.turns.capturePendingSend('m2')
    expect(pendingM2()).toBe(true)

    // Write prompt 1's end_turn and prompt 2's first chunk in a single stdout frame chunk.
    const yieldFrame = JSON.stringify({
      jsonrpc: '2.0',
      id: h.prompts[0].id,
      result: { stopReason: 'end_turn' }
    })
    const steeredReplyFrame = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: PROVIDER_SESSION_ID,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Ack steer' }
        }
      }
    })
    h.agent.stdout.write(`${yieldFrame}\n${steeredReplyFrame}\n`)
    await tick()

    const turn1End = endedTurnRows(h.steps).find((row) => row.turnId === 'prompt:m1')
    expect(turn1End?.write).toMatchObject({ state: 'completed', outcome: 'success' })

    const backgroundWorking = backgroundTaskBlocks(h.steps).find(
      (block) => block.taskId === 'call-bg' && block.state === 'working'
    )
    expect(backgroundWorking).toMatchObject({ taskId: 'call-bg', state: 'working' })

    // Flush the live assistant text chunk into a committed snapshot.
    h.lane.flush()
    const steerReply = assistantTextSteps(h.steps).find((step) => step.text === 'Ack steer')
    expect(steerReply?.turnScope?.kind).toBe('turn')
    const turnItemId =
      steerReply?.turnScope?.kind === 'turn'
        ? decodeURIComponent(decodeURIComponent(steerReply.turnScope.turnItemId))
        : ''
    expect(turnItemId).toContain('prompt:m2')
    expect(h.lane.openTurnId).toContain('prompt%3Am2')
    expect(h.settlements).toContainEqual({
      clientMessageId: 'm2',
      providerIdentity: { provider: 'orca', clientMessageId: 'm2' }
    })

    // Background tool completes during turn 2 and settles its background task.
    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-bg',
        status: 'completed',
        rawOutput: { combinedOutput: 'BG_DONE', exitCode: 0 }
      }
    })
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()

    const backgroundDone = backgroundTaskBlocks(h.steps).find(
      (block) => block.taskId === 'call-bg' && block.state === 'done'
    )
    expect(backgroundDone).toMatchObject({
      taskId: 'call-bg',
      state: 'done',
      summary: 'BG_DONE'
    })
    expect(h.cancels).toHaveLength(0)
    expect(h.turns.running).toBe(false)
    expect(pendingM2()).toBe(false)
  })

  it('sends a burst of three at once, in order, and answers the later two in one turn', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'second')
    h.send('m3', 'third')
    await tick()

    expect(h.prompts.map(promptText)).toEqual(['first', 'second', 'third'])
    expect(h.cancels).toHaveLength(0)

    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await startNextReply(h.agent)
    h.agent.reply(h.prompts[2], { stopReason: 'end_turn' })
    await tick()

    const completedTurns = endedTurnRows(h.steps)
      .filter((row) => row.write.state === 'completed')
      .map((row) => row.turnId)
    expect(completedTurns).toEqual(['prompt:m1', 'prompt:m2'])
    expect(h.cancels).toHaveLength(0)
    expect(h.turns.running).toBe(false)
  })

  it('carries Stop across steers already sent', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    await tick()
    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        kind: 'execute',
        title: 'sleep 10',
        status: 'in_progress'
      }
    })
    h.send('m2', 'already on wire')
    h.send('m3', 'also on wire')
    await tick()

    let idle = false
    const waitIdle = h.turns.whenIdle().then(() => {
      idle = true
    })

    // Both are on the wire, so Stop has nothing queued to withdraw.
    expect(h.turns.stop(5_000)).toBe(false)
    await h.child.cancel()
    await tick()

    expect(h.settlements.some((s) => s.clientMessageId !== 'm1')).toBe(false)
    expect(idle).toBe(false)

    // Prompt 1 yields before observing cancel; Stop stays active and re-issues cancel once.
    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await tick()

    expect(h.turns.stopped).toBe(true)
    expect(h.turns.running).toBe(true)
    expect(idle).toBe(false)
    expect(h.cancels).toHaveLength(2)

    h.agent.reply(h.prompts[2], { stopReason: 'cancelled' })
    await waitIdle
    await tick()

    expect(h.cancels).toHaveLength(2)
    expect(h.turns.stopped).toBe(false)
    expect(h.turns.running).toBe(false)
    // Cancelled turns must not background interrupted tool calls.
    expect(backgroundTaskBlocks(h.steps)).toEqual([])
  })

  it('rejects a pre-open steer refusal without disrupting the active prompt or the next steer', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'bad steer')
    h.send('m3', 'good steer')
    await tick()
    expect(h.prompts).toHaveLength(3)

    h.agent.fail(h.prompts[1], -32602, 'Invalid prompt')
    await tick()

    expect(h.settlements).toContainEqual(
      expect.objectContaining({ clientMessageId: 'm2', state: 'rejected' })
    )
    expect(h.turns.running).toBe(true)
    expect(h.prompts).toHaveLength(3)

    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await tick()
    h.agent.reply(h.prompts[2], { stopReason: 'end_turn' })
    await tick()

    expect(h.turns.running).toBe(false)
    expect(h.settlements).toContainEqual(
      expect.objectContaining({
        clientMessageId: 'm3',
        providerIdentity: { provider: 'orca', clientMessageId: 'm3' }
      })
    )
  })

  it('ends the session when a steer is refused because the session is lost', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'steer')
    await tick()

    h.agent.fail(h.prompts[1], -32002, `Session not found: ${PROVIDER_SESSION_ID}`)
    await tick()

    expect(h.settlements).toContainEqual(
      expect.objectContaining({ clientMessageId: 'm2', state: 'rejected' })
    )
    expect(h.sessionLosses).toHaveLength(1)
    // A message sent now must not reach the lost session.
    h.send('m3', 'after the loss')
    await tick()
    expect(h.prompts).toHaveLength(2)
  })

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

  it('settles a steer answered ahead of the active prompt into the active turn', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'second')
    await tick()

    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.running).toBe(true)
    expect(h.lane.openTurnId).toContain('prompt%3Am1')
    expect(h.settlements).toContainEqual(
      expect.objectContaining({
        clientMessageId: 'm2',
        answeredInTurn: expect.objectContaining({ via: 'steer' })
      })
    )

    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await tick()

    expect(endedTurnRows(h.steps).map((row) => row.turnId)).toEqual(['prompt:m1'])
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

  it('carries a permission-transition interrupt onto an already-sent concurrent steer', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'in flight steer')
    await tick()

    h.turns.interruptForPermissionTransition()
    await tick()
    expect(h.cancels).toHaveLength(1)

    h.agent.reply(h.prompts[0], { stopReason: 'cancelled' })
    await tick()
    expect(h.cancels).toHaveLength(2)

    h.agent.reply(h.prompts[1], { stopReason: 'cancelled' })
    await tick()
    expect(h.turns.running).toBe(false)
  })

  it('keeps a permission interrupt a stop when the steer was taken into the interrupted turn', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first')
    h.send('m2', 'in flight steer')
    await tick()

    h.turns.interruptForPermissionTransition()
    await tick()
    expect(h.cancels).toHaveLength(1)

    // Steer answers end_turn out of order before the active prompt finishes.
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()
    h.agent.reply(h.prompts[0], { stopReason: 'cancelled' })
    await tick()

    expect(h.cancels).toHaveLength(1)
    expect(h.turns.running).toBe(false)
    expect(endedTurnRows(h.steps)).toEqual([
      {
        turnId: 'prompt:m1',
        write: expect.objectContaining({ state: 'interrupted', outcome: 'cancellation' })
      }
    ])
    expect(endedTurnRows(h.steps)[0]?.write).not.toHaveProperty('steered')
  })

  it('keeps cancel-to-steer when promptSteers is disabled', async () => {
    const h = await createHarness({ promptSteers: false })
    h.send('m1', 'first')
    h.send('m2', 'steer')
    await tick()

    expect(h.prompts).toHaveLength(1)
    expect(h.cancels).toHaveLength(1)

    h.agent.reply(h.prompts[0], { stopReason: 'cancelled' })
    await tick()

    expect(h.prompts).toHaveLength(2)
  })

  it('steers concurrently for both mail and cancel modes when promptSteers is enabled', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'first', 'cancel')
    await tick()
    h.send('m2', 'manual steer button', 'cancel')
    await tick()

    expect(h.prompts).toHaveLength(2)
    expect(h.cancels).toHaveLength(0)

    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await startNextReply(h.agent)
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()

    expect(endedTurnRows(h.steps).map((row) => row.turnId)).toEqual(['prompt:m1', 'prompt:m2'])
    expect(h.cancels).toHaveLength(0)
    expect(h.turns.running).toBe(false)
  })

  it('preserves a confirmed out-of-order steering reply during teardown', async () => {
    for (const cause of [undefined, new AcpAuthRequiredError('sign in again')]) {
      const h = await createHarness({ promptSteers: true })
      h.send('m1', 'first')
      h.send('m2', 'confirmed before close')
      await tick()

      // Steer confirms before active yields, then connection tears down before promotion.
      h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
      await tick()
      h.turns.end('connection lost', cause)

      expect(h.settlements).toContainEqual(
        expect.objectContaining({
          clientMessageId: 'm2',
          providerIdentity: { provider: 'orca', clientMessageId: 'm2' }
        })
      )
      expect(h.turns.running).toBe(false)
    }
  })

  it('waits non-destructively for an adopted earlier prompt before resuming concurrent steering', async () => {
    const h = await createHarness({ promptSteers: true })
    const earlier = Promise.withResolvers<{ stopReason: 'end_turn' }>()
    h.turns.adoptEarlier('m-adopted', () => earlier.promise)
    h.send('m-steer', 'after adopted turn', 'mail')
    await tick()

    // Does not overlap or cancel an adopted pre-restart prompt.
    expect(h.prompts).toHaveLength(0)
    expect(h.cancels).toHaveLength(0)
    expect(h.turns.holdsSteers()).toBe(true)

    earlier.resolve({ stopReason: 'end_turn' })
    await tick()
    expect(h.prompts.map(promptText)).toEqual(['after adopted turn'])

    // Once the adopted prompt settles, normal concurrent steering resumes.
    h.send('m-steer-2', 'concurrent follow-up', 'mail')
    await tick()
    expect(h.prompts.map(promptText)).toEqual(['after adopted turn', 'concurrent follow-up'])
    expect(h.cancels).toHaveLength(0)

    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await startNextReply(h.agent)
    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()

    expect(endedTurnRows(h.steps).map((row) => row.turnId)).toEqual([
      'prompt:m-adopted',
      'prompt:m-steer',
      'prompt:m-steer-2'
    ])
    expect(h.turns.running).toBe(false)
  })

  it('keeps running execute tasks in live child work across a concurrent steer until completion or idle', async () => {
    const h = await createHarness({ promptSteers: true })
    h.send('m1', 'start background commands')
    await tick()

    // First command hands off in-turn once the planner speaks; second stays in_progress at yield.
    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-in-turn',
        kind: 'execute',
        title: 'sleep 10',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 10' }
      }
    })
    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'First command is running.' }
      }
    })
    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call-at-yield',
        kind: 'execute',
        title: 'sleep 20',
        status: 'in_progress',
        rawInput: { CommandLine: 'sleep 20' }
      }
    })
    await tick()

    h.send('m2', 'status check')
    await tick()
    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await startNextReply(h.agent)

    const liveIds = h.childWorkEvidence
      .filter((item) => item.type === 'live')
      .map((item) => item.child.handle.id)
    const removedBeforeM2End = h.childWorkEvidence.filter((item) => item.type === 'removed')
    expect(liveIds).toEqual(['acp-task:call-in-turn', 'acp-task:call-at-yield'])
    expect(removedBeforeM2End).toEqual([])
    expect(h.lane.translator.backgroundTasks.hidesFromChildWork('call-in-turn')).toBe(false)
    expect(h.lane.translator.backgroundTasks.hidesFromChildWork('call-at-yield')).toBe(false)

    // First command finishes during m2 and clears its live dock entry; second outlives m2 and demotes at idle.
    h.agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-in-turn',
        status: 'completed',
        rawOutput: { combinedOutput: 'DONE_1', exitCode: 0 }
      }
    })
    await tick()
    expect(
      h.childWorkEvidence.filter((item) => item.type === 'removed').map((item) => item.handle.id)
    ).toEqual(['acp-task:call-in-turn'])

    h.agent.reply(h.prompts[1], { stopReason: 'end_turn' })
    await tick()
    expect(
      h.childWorkEvidence.filter((item) => item.type === 'removed').map((item) => item.handle.id)
    ).toEqual(['acp-task:call-in-turn', 'acp-task:call-at-yield'])
    expect(h.lane.translator.backgroundTasks.hidesFromChildWork('call-at-yield')).toBe(true)
    expect(h.turns.running).toBe(false)
  })

  it('routes a pre-open concurrent steer sign-in error to the managed account', async () => {
    const h = await createHarness({
      promptSteers: true,
      dialect: ANTIGRAVITY_AGY_ORCA_HOME_DIALECT
    })
    h.send('m1', 'first')
    h.send('m2', 'auth steer')
    await tick()

    h.agent.fail(h.prompts[1], -32000, 'Authentication required')
    await tick()

    expect(h.settlements).toContainEqual(
      expect.objectContaining({
        clientMessageId: 'm2',
        state: 'rejected',
        rejection: expect.objectContaining({ kind: 'notSignedIn', account: 'managed' })
      })
    )
    h.agent.reply(h.prompts[0], { stopReason: 'end_turn' })
    await tick()
    expect(h.turns.running).toBe(false)
  })
})
