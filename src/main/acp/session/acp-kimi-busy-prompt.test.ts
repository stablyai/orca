import { afterEach, expect, it, vi } from 'vitest'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { buildCustomAcpLaunchSpec } from '../launch/custom-acp-launch-spec'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { AcpAgentError } from '../transport/acp-errors'
import { isAcpReadySession } from './children/acp-structured-child'
import { acpStopHasWork, interruptAcpTurn } from '../turns/acp-structured-stop'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

const BUSY_MESSAGE = 'Invalid request: another turn is already in progress'

function statusErrorRows(steps: readonly unknown[]) {
  return steps.filter(
    (step) =>
      typeof step === 'object' &&
      step !== null &&
      'kind' in step &&
      step.kind === 'item' &&
      'resolution' in step &&
      typeof step.resolution === 'object' &&
      step.resolution !== null &&
      'body' in step.resolution &&
      typeof step.resolution.body === 'object' &&
      step.resolution.body !== null &&
      'kind' in step.resolution.body &&
      step.resolution.body.kind === 'status' &&
      'tone' in step.resolution.body &&
      step.resolution.body.tone === 'error'
  )
}

function settlementSteps(steps: readonly unknown[]) {
  return steps.filter(
    (step) =>
      typeof step === 'object' && step !== null && 'kind' in step && step.kind === 'settlement'
  )
}

afterEach(async () => {
  vi.useRealTimers()
  await removeScriptedAcpRunFolders()
})

it('keeps retrying Kimi busy refusals past 60s with a waiting row, ignores unrelated updates, and clears on PromptResponse', async () => {
  const { session, agent, steps, activities } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: KIMI_LAUNCH_SPEC
  })
  expect(isAcpReadySession(session)).toBe(true)
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  const turns = session.turns
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let attempts = 0
  let acceptedFrame: Parameters<Parameters<typeof agent.on>[1]>[0] | null = null
  agent.on('session/prompt', (frame) => {
    attempts += 1
    if (attempts <= 14) {
      agent.fail(frame, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
      return
    }
    acceptedFrame = frame
  })

  turns.dispatch(
    { clientMessageId: 'long-wait', prompt: [{ type: 'text', text: 'follow up' }], requestedAt: 1 },
    'steer'
  )
  await tick()

  expect(turns.running).toBe(true)
  expect(acpStopHasWork(session)).toBe(true)
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Along-wait'),
    text: 'Server busy · retrying',
    retry: {
      kind: 'server_error',
      retryAt: expect.any(Number),
      rawMessage: BUSY_MESSAGE
    }
  })

  // Output from Kimi's own self-started turn during backoff must not clear the waiting row.
  agent.notify('session/update', {
    sessionId: 'agent-1',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Internal goal turn still running' }
    }
  })
  await tick()
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Along-wait'),
    retry: { kind: 'server_error' }
  })

  // Keeps retrying past 60s without timing out or flickering the waiting row off between refusals.
  const clearsBeforeAccept = activities.filter((entry) => entry === null).length
  await vi.advanceTimersByTimeAsync(60_000)
  expect(attempts).toBeGreaterThanOrEqual(13)
  expect(acceptedFrame).toBeNull()
  expect(turns.running).toBe(true)
  expect(activities.filter((entry) => entry === null).length).toBe(clearsBeforeAccept)
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Along-wait'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // Once Kimi finishes its internal turn and answers the retry RPC, the waiting row clears and the turn succeeds.
  await vi.advanceTimersByTimeAsync(10_000)
  expect(acceptedFrame).not.toBeNull()
  agent.reply(acceptedFrame!, { stopReason: 'end_turn' })
  await tick()

  expect(activities.at(-1)).toBeNull()
  expect(turns.running).toBe(false)
  expect(statusErrorRows(steps)).toEqual([])
  expect(settlementSteps(steps)).toMatchObject([
    { resolution: { ending: { end: { state: 'completed', outcome: 'success' } } } }
  ])
})

it('cancels a busy-held Kimi prompt cleanly on Stop and clears its waiting row immediately even mid-retry', async () => {
  const { session, agent, steps, activities } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: KIMI_LAUNCH_SPEC
  })
  expect(isAcpReadySession(session)).toBe(true)
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  const turns = session.turns
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let calls = 0
  let pendingRetryFrame: Parameters<Parameters<typeof agent.on>[1]>[0] | null = null
  agent.on('session/prompt', (frame) => {
    calls += 1
    if (calls === 1) {
      agent.fail(frame, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
      return
    }
    if (calls === 2) {
      pendingRetryFrame = frame
      return
    }
    agent.reply(frame, { stopReason: 'end_turn' })
  })

  turns.dispatch(
    {
      clientMessageId: 'stop-me',
      prompt: [{ type: 'text', text: 'wait then stop' }],
      requestedAt: 1
    },
    'steer'
  )
  await tick()
  expect(acpStopHasWork(session)).toBe(true)
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Astop-me'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // Retry #2 is now pending on the wire; Stop must clear the wire activity immediately before RPC settles.
  await vi.advanceTimersByTimeAsync(1_000)
  expect(pendingRetryFrame).not.toBeNull()
  interruptAcpTurn(session, 'stop')
  expect(activities.at(-1)).toBeNull()

  agent.fail(pendingRetryFrame!, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
  await tick()

  expect(turns.running).toBe(false)
  expect(activities.at(-1)).toBeNull()
  expect(statusErrorRows(steps)).toEqual([])
  const endings = settlementSteps(steps)
  expect(endings).toMatchObject([
    { resolution: { ending: { end: { state: 'interrupted', outcome: 'cancellation' } } } }
  ])
  expect(JSON.stringify(endings)).not.toContain('"steered"')

  // The next send after Stop delivers normally once Kimi is free.
  turns.dispatch(
    { clientMessageId: 'after-stop', prompt: [{ type: 'text', text: 'next' }], requestedAt: 2 },
    'steer'
  )
  await tick()
  expect(turns.running).toBe(false)
  expect(settlementSteps(steps)).toMatchObject([
    { resolution: { ending: { end: { state: 'interrupted', outcome: 'cancellation' } } } },
    { resolution: { ending: { end: { state: 'completed', outcome: 'success' } } } }
  ])
})

it('fails a replaced busy-held Kimi prompt without steered, shows the replacement waiting row, and clears it on acceptance', async () => {
  const { session, agent, steps, settled, activities } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: KIMI_LAUNCH_SPEC
  })
  expect(isAcpReadySession(session)).toBe(true)
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  const turns = session.turns
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let busy = true
  agent.on('session/prompt', (frame) =>
    busy
      ? agent.fail(frame, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
      : agent.reply(frame, { stopReason: 'end_turn' })
  )

  turns.dispatch(
    { clientMessageId: 'first', prompt: [{ type: 'text', text: 'first' }], requestedAt: 1 },
    'steer'
  )
  await tick()
  expect(turns.running).toBe(true)
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Afirst'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // Replacing the waiting prompt settles `first` as failed (not steered) and shows `second`'s own waiting row.
  turns.dispatch(
    { clientMessageId: 'second', prompt: [{ type: 'text', text: 'second' }], requestedAt: 2 },
    'steer'
  )
  await tick()
  expect(turns.running).toBe(true)
  expect(statusErrorRows(steps)).toMatchObject([
    {
      options: {
        turnScope: { kind: 'turn', turnItemId: expect.stringContaining('prompt%253Afirst') }
      },
      resolution: { body: { kind: 'status', tone: 'error', text: BUSY_MESSAGE } }
    }
  ])
  const firstEndings = settlementSteps(steps)
  expect(firstEndings).toMatchObject([
    { resolution: { ending: { end: { state: 'completed', outcome: 'failure' } } } }
  ])
  expect(JSON.stringify(firstEndings)).not.toContain('"steered"')
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Asecond'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // Once Kimi frees up, `second` is accepted on retry, clears its waiting row, and succeeds.
  busy = false
  await vi.advanceTimersByTimeAsync(1_000)
  await tick()

  expect(turns.running).toBe(false)
  expect(activities.at(-1)).toBeNull()
  expect(settlementSteps(steps)).toMatchObject([
    { resolution: { ending: { end: { state: 'completed', outcome: 'failure' } } } },
    { resolution: { ending: { end: { state: 'completed', outcome: 'success' } } } }
  ])
  expect(
    settled.filter(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        'clientMessageId' in entry &&
        entry.clientMessageId === 'second'
    )
  ).toEqual([
    { clientMessageId: 'second', providerIdentity: { provider: 'orca', clientMessageId: 'second' } }
  ])
})

it('clears the replacement waiting status on output during an in-flight retry, shows it again on refusal, and clears it on mid-retry replacement', async () => {
  const { session, agent, steps, activities } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: KIMI_LAUNCH_SPEC
  })
  expect(isAcpReadySession(session)).toBe(true)
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  const turns = session.turns
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let calls = 0
  let heldRetry: Parameters<Parameters<typeof agent.on>[1]>[0] | null = null
  agent.on('session/prompt', (frame) => {
    calls += 1
    if (calls === 1 || calls === 2) {
      // Attempt 1 of A and attempt 1 of B are refused immediately.
      agent.fail(frame, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
      return
    }
    if (calls === 3 || calls === 4) {
      // Hold B's retries #2 and #3 in flight.
      heldRetry = frame
      return
    }
    agent.fail(frame, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
  })

  // 1. Prompt A is refused; Kimi's self-started turn opens tool X during A's backoff.
  turns.dispatch(
    { clientMessageId: 'prompt-a', prompt: [{ type: 'text', text: 'A' }], requestedAt: 1 },
    'steer'
  )
  await tick()
  agent.notify('session/update', {
    sessionId: 'agent-1',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tool-x',
      title: 'Bash',
      status: 'in_progress'
    }
  })
  await tick()

  // 2. Prompt B replaces A and is also refused.
  turns.dispatch(
    { clientMessageId: 'prompt-b', prompt: [{ type: 'text', text: 'B' }], requestedAt: 2 },
    'steer'
  )
  await tick()
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Aprompt-b'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // 3. B's retry #2 is now in flight; tool X completes and text arrives before Kimi answers.
  const activityCountBeforeRetry = activities.length
  await vi.advanceTimersByTimeAsync(1_000)
  expect(heldRetry).not.toBeNull()
  agent.notify('session/update', {
    sessionId: 'agent-1',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tool-x',
      status: 'completed'
    }
  })
  agent.notify('session/update', {
    sessionId: 'agent-1',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Unrelated self-started turn output' }
    }
  })
  await tick()

  // An unanswered retry with output no longer counts as refused, until Kimi refuses it.
  expect(activities.slice(activityCountBeforeRetry)).toEqual([null])
  agent.fail(heldRetry!, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
  await tick()
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Aprompt-b'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // 4. Prompt C replaces B while B's retry #3 is still pending -> B's waiting row clears immediately on cancel.
  await vi.advanceTimersByTimeAsync(2_000)
  expect(calls).toBe(4)
  turns.dispatch(
    { clientMessageId: 'prompt-c', prompt: [{ type: 'text', text: 'C' }], requestedAt: 3 },
    'steer'
  )
  expect(activities.at(-1)).toBeNull()

  // Kimi now refuses B's in-flight retry #3 -> B settles as failure (not steered), C opens and shows its own waiting row.
  agent.fail(heldRetry!, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
  await tick()

  expect(statusErrorRows(steps)).toMatchObject([
    {
      options: {
        turnScope: { kind: 'turn', turnItemId: expect.stringContaining('prompt%253Aprompt-a') }
      },
      resolution: { body: { kind: 'status', tone: 'error', text: BUSY_MESSAGE } }
    },
    {
      options: {
        turnScope: { kind: 'turn', turnItemId: expect.stringContaining('prompt%253Aprompt-b') }
      },
      resolution: { body: { kind: 'status', tone: 'error', text: BUSY_MESSAGE } }
    }
  ])
  expect(settlementSteps(steps)).toMatchObject([
    { resolution: { ending: { end: { state: 'completed', outcome: 'failure' } } } },
    { resolution: { ending: { end: { state: 'completed', outcome: 'failure' } } } }
  ])
  expect(JSON.stringify(settlementSteps(steps))).not.toContain('"steered"')
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Aprompt-c'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })
})

it.each([
  {
    name: 'Kimi',
    spec: KIMI_LAUNCH_SPEC,
    refusal: { code: -32600, message: BUSY_MESSAGE, data: { code: 'turn.agent_busy' } }
  },
  {
    name: 'OMP',
    spec: acpLaunchSpecFor('omp')!,
    refusal: { code: -32003, message: 'Session busy', data: { reason: 'session_busy' } }
  },
  {
    name: 'Custom ACP',
    spec: buildCustomAcpLaunchSpec({
      id: 'custom-busy',
      name: 'Custom Busy',
      command: 'custom-busy',
      args: ['acp']
    }),
    refusal: { code: -32901, message: 'The session is busy.', data: { reason: 'session_busy' } }
  }
])(
  'clears the waiting status once an accepted $name retry streams output, before its reply ends',
  async ({ spec, refusal }) => {
    const { session, agent, activities } = await acquireScriptedAcpRun({ toolFree: false, spec })
    if (!isAcpReadySession(session)) {
      throw new Error('expected ready ACP session')
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const frames: Parameters<Parameters<typeof agent.on>[1]>[0][] = []
    agent.on('session/prompt', (frame) => {
      frames.push(frame)
      if (frames.length === 1) {
        agent.fail(frame, refusal.code, refusal.message, refusal.data)
      }
    })
    session.turns.dispatch(
      { clientMessageId: 'accepted', prompt: [{ type: 'text', text: 'go' }], requestedAt: 1 },
      'steer'
    )
    await tick()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(frames).toHaveLength(2)
    expect(activities.at(-1)).toMatchObject({ retry: { kind: 'server_error' } })

    const stream = async (sessionId: string, text: string): Promise<void> => {
      agent.notify('session/update', {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
      })
      await tick()
    }
    await stream('child-1', 'A subagent is not the held prompt')
    expect(activities.at(-1)).toMatchObject({ retry: { kind: 'server_error' } })

    const shown = activities.length
    await stream('agent-1', 'Working')
    expect(activities.slice(shown)).toEqual([null])

    await stream('agent-1', ' on it')
    agent.reply(frames[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(session.turns.running).toBe(false)
    expect(activities.slice(shown).every((activity) => activity === null)).toBe(true)
  }
)

it('retries the declared model selector after session_busy even when another option has ID model', async () => {
  const options = new AcpStructuredOptions()
  const configOptions = [
    {
      id: 'model',
      name: 'Context size',
      category: 'model_config' as const,
      type: 'select' as const,
      currentValue: 'small',
      options: [
        { value: 'small', name: 'Small' },
        { value: 'large', name: 'Large' }
      ]
    },
    {
      id: 'engine',
      name: 'Model',
      category: 'model' as const,
      type: 'select' as const,
      currentValue: 'fast',
      options: [
        { value: 'fast', name: 'Fast' },
        { value: 'smart', name: 'Smart' }
      ]
    }
  ]
  options.adoptSession({ configOptions }, 'new')
  let attempts = 0
  const connection = {
    setConfigOption: async (
      configId: string,
      value: string,
      _meta?: unknown,
      received?: (reply: { configOptions: typeof configOptions }) => void
    ) => {
      attempts += 1
      if (attempts === 1) {
        throw new AcpAgentError(-32901, 'The session is busy.', { reason: 'session_busy' })
      }
      const reply = {
        configOptions: configOptions.map((option) =>
          option.id === configId ? { ...option, currentValue: value } : option
        )
      }
      received?.(reply)
      return reply
    },
    setModel: async () => ({})
  }
  const models = options.read().models
  await applyAcpSessionOption(
    { spec: { agent: 'custom-busy' }, connection, options },
    { key: 'model', value: models[1]!.id },
    { agent: 'custom-busy', timeoutMs: 5_000 }
  )
  expect(attempts).toBe(2)
  expect(options.configOptions.map((row) => row.currentValue)).toEqual(['small', 'smart'])
  expect(options.currentModel()).toBe('smart')
})
