import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

const MINUTE = 60_000

beforeEach(() => void vi.useFakeTimers({ now: 0 }))
afterEach(() => void vi.useRealTimers())

/** A chat whose turn a person's message opened; `silent` is what its readers were last told. */
function runningTurn() {
  let activity: AgentSessionTurnActivity | null = null
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      setActivity: (next) => {
        activity = next
      }
    }
  })
  const send = (message: Record<string, unknown>, startsTurn?: true) =>
    journal.handle({
      type: 'message',
      sessionId: 'orca',
      observedAt: Date.now(),
      message: { session_id: 'claude-1', parent_tool_use_id: null, ...message },
      ...(startsTurn ? { startsTurn } : {})
    })
  send({ type: 'user', uuid: 'prompt', message: { role: 'user', content: [text('hi')] } }, true)
  return { journal, send, silent: () => activity?.silent === true }
}

const text = (value: string) => ({ type: 'text', text: value })
const command = {
  type: 'assistant',
  uuid: 'call',
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'make' } }]
  }
}
const announcedRetry = {
  type: 'system',
  subtype: 'api_retry',
  attempt: 1,
  max_retries: 10,
  error_status: 429,
  error: 'rate_limit',
  retry_delay_ms: 20 * MINUTE
}
const commandDone = {
  type: 'user',
  uuid: 'result',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }]
  }
}

it('says a turn is silent after ten minutes without a frame, until the next one', () => {
  const { send, silent } = runningTurn()
  vi.advanceTimersByTime(10 * MINUTE - 1)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(1)
  expect(silent()).toBe(true)
  send({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 5 })
  expect(silent()).toBe(false)
})

it('takes hidden thinking for a sign of life', () => {
  const { send, silent } = runningTurn()
  for (let minute = 0; minute < 30; minute += 5) {
    vi.advanceTimersByTime(5 * MINUTE)
    send({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: minute })
    expect(silent()).toBe(false)
  }
})

it('leaves a long command alone and counts anew from its result', () => {
  const { send, silent } = runningTurn()
  send(command)
  vi.advanceTimersByTime(45 * MINUTE)
  expect(silent()).toBe(false)
  send(commandDone)
  vi.advanceTimersByTime(9 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(MINUTE)
  expect(silent()).toBe(true)
})

it('waits out a retry the provider scheduled and a compaction', () => {
  const retry = runningTurn()
  retry.send(announcedRetry)
  vi.advanceTimersByTime(MINUTE)
  retry.send({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } })
  vi.advanceTimersByTime(28 * MINUTE)
  expect(retry.silent()).toBe(false)
  vi.advanceTimersByTime(MINUTE)
  expect(retry.silent()).toBe(true)

  const early = runningTurn()
  early.send(announcedRetry)
  vi.advanceTimersByTime(11 * MINUTE)
  early.send({ type: 'stream_event', event: { type: 'message_start', message: {} } })
  vi.advanceTimersByTime(10 * MINUTE)
  expect(early.silent()).toBe(true)

  const compaction = runningTurn()
  compaction.send({ type: 'system', subtype: 'status', status: 'compacting' })
  vi.advanceTimersByTime(30 * MINUTE)
  expect(compaction.silent()).toBe(false)
})

it('says nothing once the turn is over', () => {
  const { send, silent } = runningTurn()
  send({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  vi.advanceTimersByTime(30 * MINUTE)
  expect(silent()).toBe(false)
})
