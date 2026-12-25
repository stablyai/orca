import { afterEach, expect, it, vi } from 'vitest'
import { KIMI_LAUNCH_SPEC } from '../../kimi/kimi-acp-launch-spec'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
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

it('does not falsely clear replacement waiting status on earlier-turn tool completion or text during an in-flight retry, and clears immediately on mid-retry replacement', async () => {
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
  let inFlightBRetry: Parameters<Parameters<typeof agent.on>[1]>[0] | null = null
  agent.on('session/prompt', (frame) => {
    calls += 1
    if (calls === 1 || calls === 2) {
      // Attempt 1 of A and attempt 1 of B are refused immediately.
      agent.fail(frame, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
      return
    }
    if (calls === 3) {
      // Hold B's retry #2 in flight while unrelated output arrives on the wire.
      inFlightBRetry = frame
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

  // 3. B's retry #2 is now in flight; tool X completes and internal text arrives BEFORE Kimi refuses retry #2.
  const activityCountBeforeRetry = activities.length
  await vi.advanceTimersByTimeAsync(1_000)
  expect(inFlightBRetry).not.toBeNull()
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

  // Unrelated updates must NOT clear B's waiting row while retry #2 is unproven.
  expect(activities.slice(activityCountBeforeRetry)).toEqual([])
  expect(activities.at(-1)).toMatchObject({
    turnId: expect.stringContaining('prompt%3Aprompt-b'),
    retry: { kind: 'server_error', rawMessage: BUSY_MESSAGE }
  })

  // 4. Prompt C replaces B while B's retry #2 is still pending -> B's waiting row clears immediately on cancel.
  turns.dispatch(
    { clientMessageId: 'prompt-c', prompt: [{ type: 'text', text: 'C' }], requestedAt: 3 },
    'steer'
  )
  expect(activities.at(-1)).toBeNull()

  // Kimi now refuses B's in-flight retry #2 -> B settles as failure (not steered), C opens and shows its own waiting row.
  agent.fail(inFlightBRetry!, -32600, BUSY_MESSAGE, { code: 'turn.agent_busy' })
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
