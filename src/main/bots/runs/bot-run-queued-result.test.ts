import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { ClaudeChildWorkDecoder } from '../../claude/child-work/claude-child-work-decoder'
import { createClaudeJournalTranslator } from '../../claude/structured/journal/claude-structured-journal-translation'
import { ClaudeChildWorkPublisher } from '../../claude/structured/lifecycle/claude-child-work-publisher'
import { ClaudePromptRegistry } from '../../claude/structured/permissions/claude-prompt-registry'
import {
  HOST_TEST_NOW as now,
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_THREAD as thread
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendUsageLimitedTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import {
  assistantText,
  bgToolUse,
  successResult,
  taskNotif,
  taskStarted
} from './bot-run-background-work.test-fixture'
import { watchBotTurnEnds } from './bot-run-turn-watch'

it('ends the queued automation run when group Stop returns the unsent card', async () => {
  const member = 'bot-group-member-scout'
  const chat = await createQueuedMessageTestRig({ sessionId: member })
  onTestFinished(() => chat.dispose())
  await chat.workingSend()
  const { id, result } = chat.send('Weekly report', 'queue-if-active', {
    internal: true,
    origin: 'automation-run'
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  const queue = chat.journal().queuedMessages
  const { fingerprint } = (await queue.get(id))!
  const watch = watchBotTurnEnds(chat.host, { waitForBackgroundWork: true })
  const run = watch.next({ sessionId: member, clientMessageId: id, fingerprint })
  await queue.returnStopped([id])
  expect(await run).toEqual({ unavailable: 'stopped' })
})

const taskLine = (id: string, origin: Record<string, unknown> = {}) => ({
  type: 'user',
  uuid: `line-${id}`,
  isReplay: true,
  message: {
    role: 'user',
    content: `<task-notification>\n<task-id>${id}</task-id>\n<summary>Done</summary>\n</task-notification>`
  },
  origin: { kind: 'task-notification', producer: 'session-task', ...origin }
})

async function queuedAnswer({ monitored = false, tasks = ['a', 'b'] } = {}) {
  const status = new AgentHookServer()
  const chat = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/fixture/codex' }),
      statusSink: {
        publish: (...args) => status.ingestStructuredStatus(...args),
        forget: (subject) => status.dropStructuredStatus(subject),
        publishChildWork: (...args) => status.structuredChildWork.ingest(...args),
        readChildWorkRecords: (subject) => status.structuredChildWork.records(subject)
      }
    }
  })
  onTestFinished(() => chat.dispose())
  const { host } = chat
  const events = chat.providerEvents()
  const translator = createClaudeJournalTranslator({ sink: events })
  const childWork = new ClaudeChildWorkDecoder(translator.taskInvocations)
  const session = { events, translator, childWork, prompts: new ClaudePromptRegistry() }
  const publisher = new ClaudeChildWorkPublisher(
    { onChildWorkEvidence: host.publishChildWorkEvidence },
    () => session
  )
  onTestFinished(() => {
    publisher.closeAll()
    translator.dispose()
  })
  const frame = (input: Record<string, unknown>, clientMessageId?: string) => {
    const message = { session_id: thread, parent_tool_use_id: null, ...input }
    childWork.observe(message, translator.childToolOwner)
    translator.handle({
      type: 'message',
      sessionId,
      message,
      ...(clientMessageId ? { startsTurn: true, clientMessageId } : {})
    })
    publisher.publish(sessionId, session, message)
  }
  const send = async (uuid: string) => {
    const clientMessageId = await chat.workingSend()
    const fingerprint = (await chat.submission(clientMessageId))!.payloadFingerprint
    const run = watchBotTurnEnds(host, { waitForBackgroundWork: true }).next({
      sessionId,
      clientMessageId,
      fingerprint
    })
    frame(
      { type: 'user', uuid, message: { role: 'user', content: 'work on this' } },
      clientMessageId
    )
    await host.mutations.settleLateDispatch({
      sessionId,
      clientMessageId,
      providerIdentity: { provider: 'claude', sessionId: thread, uuid }
    })
    return { run }
  }
  const answer = (id: string, text: string) => {
    frame(assistantText(`text-${id}`, text))
    frame({
      ...successResult(`result-${id}`),
      num_turns: 1,
      origin: { kind: 'task-notification', runId: id }
    })
  }

  const { run } = await send('prompt')
  for (const id of tasks) {
    frame(bgToolUse(`launch-${id}`, `call-${id}`, 'Agent', { prompt: id, run_in_background: true }))
    frame(taskStarted(id, `call-${id}`, 'local_agent'))
  }
  if (monitored) {
    const monitor = { type: 'tool_use', id: 'call-logs', name: 'Monitor', input: {} }
    const started = { type: 'tool_result', tool_use_id: 'call-logs', content: 'Monitor started' }
    frame({
      type: 'assistant',
      uuid: 'monitor',
      message: { role: 'assistant', content: [monitor] }
    })
    frame(taskStarted('logs', 'call-logs', 'local_bash'))
    frame({
      type: 'user',
      uuid: 'monitor-started',
      message: { role: 'user', content: [started] },
      tool_use_result: { taskId: 'logs', timeoutMs: 90_000, persistent: false }
    })
  }
  frame(assistantText('waiting', 'Waiting.'))
  frame(successResult('sent'))
  await host.flushStreamedEvents(sessionId)
  // The last notification arrives during the turn answering the first one.
  frame({ ...taskNotif('one', 'a', 'call-a'), run_id: 'a' })
  frame(assistantText('started', 'Checking.'))
  frame({ ...taskNotif('two', 'b', 'call-b'), run_id: 'b' })
  answer('a', 'First.')
  await host.flushStreamedEvents(sessionId)
  return {
    host,
    run,
    send,
    frame,
    answer,
    hitUsageLimit: () =>
      appendUsageLimitedTurn(chat.journal(), {
        fence: chat.store.getRecord(sessionId)!.lease.runtimeFence,
        resetsAt: now + 60_000
      }),
    sendToCodex: async () => {
      const targetSelection = { agent: 'codex' as const }
      const sent = await chat.send('Go on', undefined, { targetSelection }).result
      return sent.ok && 'queued' in sent.value ? 'waits' : 'goes'
    },
    provider: () => chat.store.getRecord(sessionId)?.provider,
    exit: () => {
      childWork.clear()
      publisher.publish(sessionId)
    }
  }
}

it('keeps the agent between queued replies and waits for the last answer to be saved', async () => {
  const { host, run, answer } = await queuedAnswer()
  await host.releaseIdleSession(sessionId, true)
  expect(host.hasChildWorkOpen(sessionId)).toBe(true)
  answer('b', 'Second.')
  expect(host.hasChildWorkOpen(sessionId)).toBe(true)
  expect(await run).toEqual({ outcome: 'success', message: 'Second.' })
  expect(host.hasChildWorkOpen(sessionId)).toBe(false)
})

it('keeps the page a last answer without words wrote', async () => {
  const { run, answer } = await queuedAnswer()
  answer('b', '::orca-visual{file="report.html"}')
  expect(await run).toEqual({
    outcome: 'success',
    message: 'Checking.\n\nFirst.',
    messageWithPages: 'Checking.\n\nFirst.\n\n::orca-visual{file="report.html"}'
  })
})

it('keeps the later answer when tasks from the same request join it', async () => {
  const { run, frame, answer } = await queuedAnswer({ monitored: true })
  frame(assistantText('second-started', 'Checking again.'))
  frame(taskLine('logs'))
  frame(bgToolUse('launch-c', 'call-c', 'Bash', { command: 'check', run_in_background: true }))
  frame(taskStarted('c', 'call-c', 'local_bash'))
  frame({ ...taskNotif('three', 'c', 'call-c'), run_id: 'c' })
  frame(taskLine('c', { runId: 'c' }))
  answer('b', 'Second.')
  expect(await run).toEqual({ outcome: 'success', message: 'Second.' })
})

it('takes the answer when a Monitor line opens the reply and the result has no run id', async () => {
  const { run, frame } = await queuedAnswer({ monitored: true })
  frame(taskLine('logs'))
  frame(assistantText('saw-logs', 'Reading the log.'))
  frame(taskLine('b', { runId: 'b' }))
  frame(assistantText('both', 'Combined.'))
  frame({ ...successResult('no-run'), num_turns: 2, origin: { kind: 'task-notification' } })
  expect(await run).toEqual({ outcome: 'success', message: 'Reading the log.\n\nCombined.' })
})

it('keeps an interrupted verdict when a replacement reports work before the bot reads it', async () => {
  const { host, run, exit } = await queuedAnswer()
  exit()
  host.publishChildWorkEvidence(sessionId, [], undefined, { owedTo: new Set(['other']) })
  host.publishChildWorkEvidence(sessionId, [], undefined, {})
  expect(await run).toEqual({ outcome: 'failure', message: '', interrupted: true })
})

it.each([
  { later: [], end: { unavailable: 'shared' } },
  { later: ['c'], end: { outcome: 'success', message: 'Final report.' } }
])(
  'a reply mixed with another task is not the result, but a later $later one is',
  async (reply) => {
    const { run, frame, answer } = await queuedAnswer({ tasks: ['a', 'b', ...reply.later] })
    frame(assistantText('started-b', 'Checking the last result.'))
    frame({
      type: 'user',
      uuid: 'other-result',
      origin: { kind: 'task-notification', runId: 'other' },
      message: { role: 'user', content: 'Local task output.' }
    })
    for (const id of reply.later) {
      frame({ ...taskNotif('last', id, `call-${id}`), run_id: id })
    }
    answer('b', 'Combined report.')
    reply.later.forEach((id) => answer(id, 'Final report.'))
    expect(await run).toEqual(reply.end)
  }
)

it("keeps a run's own answer when an earlier request's task joins its turn", async () => {
  const { host, send, frame, answer } = await queuedAnswer({ tasks: ['a', 'b', 'x'] })
  answer('b', 'Second.')
  await host.flushStreamedEvents(sessionId)
  const { run } = await send('second')
  frame(assistantText('working', 'Working on it.'))
  frame({ ...taskNotif('earlier', 'x', 'call-x'), run_id: 'x' })
  frame(taskLine('x', { runId: 'x' }))
  frame(assistantText('report', 'Here is the daily report.'))
  frame({ ...successResult('own'), num_turns: 2, user_message_uuid: 'second' })
  expect(await run).toEqual({
    outcome: 'success',
    message: 'Working on it.\n\nHere is the daily report.'
  })
})

it.each([
  { type: 'local_bash' as const, tool: 'Bash' as const, message: 'Stopped it.' },
  { type: 'local_agent' as const, tool: 'Agent' as const, message: 'Agent stopped.' }
])(
  'waits for a follow-up to its own stop of a $type only when Claude sends one',
  async ({ type, tool, message }) => {
    const { host, send, frame, answer } = await queuedAnswer({ tasks: ['a', 'b', 'x'] })
    answer('b', 'Second.')
    await host.flushStreamedEvents(sessionId)
    const { run } = await send('second')
    frame(bgToolUse('launch-own', 'call-own', tool, { run_in_background: true }))
    frame(taskStarted('own', 'call-own', type))
    const ending = { type: 'system', task_id: 'own', run_id: 'own' }
    frame({ ...ending, subtype: 'task_updated', uuid: 'killed', patch: { status: 'killed' } })
    frame({ ...taskNotif('stopped', 'own', 'call-own'), ...ending, status: 'stopped' })
    const receipt = { type: 'tool_result', tool_use_id: 'call-stop', content: 'Stopped own' }
    frame({
      type: 'user',
      uuid: 'stop-result',
      message: { role: 'user', content: [receipt] },
      tool_use_result: { message: 'Stopped own', task_id: 'own', task_type: type }
    })
    frame(assistantText('final', 'Stopped it.'))
    frame({ ...successResult('sent-second'), num_turns: 3, user_message_uuid: 'second' })
    await host.flushStreamedEvents(sessionId)
    if (type === 'local_agent') {
      answer('own', 'Agent stopped.')
    }
    expect(await run).toEqual({ outcome: 'success', message })
  }
)

it('an expired Monitor owes nothing past its notice, which has no run id', async () => {
  const { host, send, frame, answer } = await queuedAnswer({ tasks: ['a', 'b', 'x'] })
  answer('b', 'Second.')
  await host.flushStreamedEvents(sessionId)
  const { run } = await send('second')
  const monitor = { type: 'tool_use', id: 'call-logs', name: 'Monitor', input: {} }
  frame({ type: 'assistant', uuid: 'monitor', message: { role: 'assistant', content: [monitor] } })
  frame(taskStarted('logs', 'call-logs', 'local_bash'))
  const ending = { type: 'system', task_id: 'logs', run_id: 'logs' }
  frame({ ...ending, subtype: 'task_updated', uuid: 'killed', patch: { status: 'killed' } })
  frame({ ...taskNotif('expired', 'logs', 'call-logs'), ...ending, status: 'stopped' })
  frame(taskLine('logs'))
  frame(assistantText('final', 'Final.'))
  frame({ ...successResult('sent-second'), num_turns: 3, user_message_uuid: 'second' })
  expect(await run).toEqual({ outcome: 'success', message: 'Final.' })
})

it('ten silent minutes release the run and a switch that waited on the answer', async () => {
  // A faked setTimeout would also expire journal reads still in flight.
  vi.useFakeTimers({ toFake: ['performance'], shouldAdvanceTime: true })
  const timers = vi.spyOn(globalThis, 'setTimeout')
  onTestFinished(() => {
    timers.mockRestore()
    vi.useRealTimers()
  })
  const { run, sendToCodex, provider } = await queuedAnswer()
  const [expireAnswer] = timers.mock.calls.findLast(
    ([, ms = 0]) => ms > 9 * 60_000 && ms <= 10 * 60_000
  )!
  expect(await sendToCodex()).toBe('waits')
  vi.advanceTimersByTime(10 * 60_000)
  expireAnswer()
  expect(await run).toEqual({ outcome: 'success', message: 'Checking.\n\nFirst.' })
  await eventually(() => expect(provider()).toBe('codex'))
})

it('a usage limit frees a switch to another agent that an owed answer held', async () => {
  const { host, hitUsageLimit, sendToCodex, provider } = await queuedAnswer()
  expect(await sendToCodex()).toBe('waits')
  expect(provider()).toBe('claude')
  await hitUsageLimit()
  expect(host.hasChildWorkOpen(sessionId)).toBe(true)
  host.collaboratorsForTests().clientDelivery.publishGenerationEnded(sessionId)
  await eventually(() => expect(provider()).toBe('codex'))
})
