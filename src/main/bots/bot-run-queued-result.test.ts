import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { ClaudeChildWorkPublisher } from '../claude/structured/lifecycle/claude-child-work-publisher'
import { ClaudePromptRegistry } from '../claude/structured/permissions/claude-prompt-registry'
import {
  HOST_TEST_NOW as now,
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_THREAD as thread
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import {
  assistantText,
  bgToolUse,
  successResult,
  taskNotif,
  taskStarted
} from './bot-run-background-work.test-fixture'
import { watchBotTurnEnds } from './bot-run-turn-watch'

async function queuedAnswer({ monitored = false } = {}) {
  const status = new AgentHookServer()
  const chat = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/fixture/codex' }),
      statusSink: {
        publish: (...args) => status.ingestStructuredStatus(...args),
        forget: (subject) => status.dropStructuredStatus(subject),
        publishChildWork: (...args) => status.ingestStructuredChildWork(...args),
        readChildWorkRecords: (subject) => status.getStructuredChildWork(subject)
      }
    }
  })
  onTestFinished(() => chat.dispose())
  const { host } = chat
  const clientMessageId = await chat.workingSend()
  const fingerprint = (await chat.submission(clientMessageId))!.payloadFingerprint
  const run = watchBotTurnEnds(host, { waitForBackgroundWork: true }).next({
    sessionId,
    clientMessageId,
    fingerprint
  })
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
  const frame = (input: Record<string, unknown>) => {
    const message = { session_id: thread, parent_tool_use_id: null, ...input }
    childWork.observe(message, translator.childToolOwner)
    translator.handle({
      type: 'message',
      sessionId,
      message,
      ...(input.uuid === 'prompt' ? { startsTurn: true, clientMessageId } : {})
    })
    publisher.publish(sessionId, session, message)
  }
  const answer = (id: string, text: string) => {
    frame(assistantText(`text-${id}`, text))
    frame({
      ...successResult(`result-${id}`),
      num_turns: 1,
      origin: { kind: 'task-notification', runId: id }
    })
  }

  frame({ type: 'user', uuid: 'prompt', message: { role: 'user', content: 'work on this' } })
  await host.settleLateDispatch({
    sessionId,
    clientMessageId,
    providerIdentity: { provider: 'claude', sessionId: thread, uuid: 'prompt' }
  })
  for (const id of ['a', 'b']) {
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

it('keeps the later answer when tasks from the same request join it', async () => {
  const { run, frame, answer } = await queuedAnswer({ monitored: true })
  const joins = (id: string, summary: string, origin: Record<string, unknown>) =>
    frame({
      type: 'user',
      uuid: `joins-${id}`,
      isReplay: true,
      message: {
        role: 'user',
        content: `<task-notification>\n<task-id>${id}</task-id>\n<summary>${summary}</summary>\n</task-notification>`
      },
      origin: { kind: 'task-notification', producer: 'session-task', ...origin }
    })
  frame(assistantText('second-started', 'Checking again.'))
  joins('logs', 'Monitor event: "logs"', {})
  frame(bgToolUse('launch-c', 'call-c', 'Bash', { command: 'check', run_in_background: true }))
  frame(taskStarted('c', 'call-c', 'local_bash'))
  frame({ ...taskNotif('three', 'c', 'call-c'), run_id: 'c' })
  joins('c', 'Background command completed', { runId: 'c' })
  answer('b', 'Second.')
  expect(await run).toEqual({ outcome: 'success', message: 'Second.' })
})

it('keeps an interrupted verdict when a replacement reports work before the bot reads it', async () => {
  const { host, run, exit } = await queuedAnswer()
  exit()
  host.publishChildWorkEvidence(sessionId, [], undefined, { owedTo: new Set(['other']) })
  host.publishChildWorkEvidence(sessionId, [], undefined, {})
  expect(await run).toEqual({ outcome: 'failure', message: '', interrupted: true })
})

it('withholds both the mixed answer and the earlier reply when another task folds in', async () => {
  const { run, frame, answer } = await queuedAnswer()
  frame(assistantText('started-b', 'Checking the last result.'))
  frame({
    type: 'user',
    uuid: 'other-result',
    origin: { kind: 'task-notification', runId: 'other' },
    message: { role: 'user', content: 'Local task output.' }
  })
  answer('b', 'Combined report.')
  expect(await run).toEqual({ unavailable: 'unattributed' })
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
