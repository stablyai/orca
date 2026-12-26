import { afterEach, expect, it, vi } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { acpChildConfirmIdle } from '../session/acp-child-relay-open-work'
import { isAcpReadySession } from '../session/children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { CURSOR_ACP_DIALECT } from './cursor-dialect'

afterEach(async () => {
  vi.useRealTimers()
  await removeScriptedAcpRunFolders()
})

// Cursor can send its own notices as reply chunks and then end the prompt normally.
function endingOf(...chunks: (string | SessionUpdate)[]) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  const events = [
    ...chunks.flatMap((chunk, index) => {
      const update =
        typeof chunk === 'string'
          ? { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }
          : chunk
      return lane.notification('session/update', { sessionId: 'root', update }, index + 2)
    }),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, chunks.length + 2)
  ]
  const end = events.find((event) => event.type === 'turn.end')
  const status = events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
  )[0]
  return { outcome: end?.type === 'turn.end' ? end.outcome : undefined, status: status?.text }
}

it('fails the turn on Cursor transport notices, including after partial execution', () => {
  const error = 'Error: RetriableError: [unavailable] upstream connect error'
  for (const notice of [error, 'Error: RetriableError: Connection stalled repeatedly']) {
    expect(endingOf(`\n\n${notice}`)).toEqual({ outcome: 'failure', status: notice })
  }
  for (const status of ['completed', 'failed'] as const) {
    const call: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'write',
      title: 'Write',
      status
    }
    expect(endingOf('Writing', call, `\n\n${error}`)).toEqual({ outcome: 'failure', status: error })
  }
  expect(endingOf(`\n\n${error}`, 'Recovered.')).toEqual({ outcome: 'success', status: undefined })
  expect(endingOf('Example: ', error).outcome).toBe('success')
  expect(endingOf(`\n\n${error}\n(quoted)`).outcome).toBe('success')
})

// Sent as cursor-agent 2026.12.10 presents a Task call, whose prompt then ends either way.
async function idleAnswersAfterTask(rawOutput: Record<string, unknown>) {
  vi.useFakeTimers({ now: 0, toFake: ['Date'] })
  const { session, agent } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: CURSOR_LAUNCH_SPEC
  })
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  agent.on('session/prompt', (frame) => {
    const call = { toolCallId: 'task-1', title: 'Task: Run the migrations' }
    for (const update of [
      {
        sessionUpdate: 'tool_call',
        ...call,
        kind: 'other',
        status: 'pending',
        rawInput: { _toolName: 'task', prompt: 'Run the migrations' }
      },
      { sessionUpdate: 'tool_call_update', ...call, status: 'completed', rawOutput }
    ]) {
      agent.notify('session/update', { sessionId: 'agent-1', update })
    }
    agent.reply(frame, { stopReason: 'end_turn' })
  })
  const prompt = [{ type: 'text' as const, text: 'migrate' }]
  session.turns.dispatch({ clientMessageId: 'p1', prompt, requestedAt: 0 }, 'steer')
  await tick()
  expect(session.turns.running).toBe(false)
  const minute = 60_000
  return Promise.all([35, 59, 61].map((at) => acpChildConfirmIdle(session, at * minute)))
}

it('keeps the agent for a bounded time while a background subagent outlives its prompt', async () => {
  expect(await idleAnswersAfterTask({ isBackground: true })).toEqual([
    'unknown',
    'unknown',
    undefined
  ])
  expect(await idleAnswersAfterTask({ durationMs: 900, isBackground: false })).toEqual([
    undefined,
    undefined,
    undefined
  ])
})
