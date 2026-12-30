import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalApprovalItem,
  AgentJournalRenderItem,
  AgentJournalResolution
} from '#shared/agent-session/journal/agent-session-journal-types'
import { selectStructuredAgentTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

const MINUTE = 60_000

beforeEach(() => void vi.useFakeTimers({ now: 0 }))
afterEach(() => void vi.useRealTimers())

/** The real host side, and what the chat's line makes of the rows and activity it sends. */
function chat() {
  const items: AgentJournalRenderItem[] = []
  let activity: AgentSessionTurnActivity | null = null
  const journal = createClaudeJournalTranslator({
    sink: {
      appendItem: (identity, body, { turnScope }) => {
        const itemId = agentJournalItemKey(identity)
        const existing = items.find((item) => item.itemId === itemId)
        if (existing) {
          existing.body = body
        } else {
          const sequence = items.length + 1
          items.push({ itemId, sequence, revision: 1, observedAt: 0, body, turnScope })
        }
      },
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
  const ask = (uuid: string) =>
    send({ type: 'user', uuid, message: { role: 'user', content: [text('hi')] } }, true)
  const line = () => selectStructuredAgentTurnActivity(items, journal.currentTurnId, activity)
  return { items, journal, send, ask, line, silent: () => line()?.silent === true }
}

function runningTurn() {
  const current = chat()
  current.ask('prompt')
  return current
}

const answer = (
  state: AgentJournalResolution['state'],
  selectedOptionId: string | null = null
): AgentJournalResolution => ({
  state,
  selectedOptionId,
  resolvedBy: null,
  resolvedAt: null
})
const text = (value: string) => ({ type: 'text', text: value })
const signOfLife = { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 5 }
const command = {
  type: 'assistant',
  uuid: 'call',
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'make' } }]
  }
}
const commandDone = {
  type: 'user',
  uuid: 'result',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }]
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
const failed = { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1 }

it('says a turn is silent after ten minutes with nothing, until the next sign of life', () => {
  const { send, silent } = runningTurn()
  vi.advanceTimersByTime(9 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(MINUTE)
  expect(silent()).toBe(true)
  send(signOfLife)
  expect(silent()).toBe(false)
})

it('never counts less than ten minutes from a sign of life that shows no row', () => {
  const { send, silent } = runningTurn()
  vi.advanceTimersByTime(9.9 * MINUTE)
  send(signOfLife)
  vi.advanceTimersByTime(9.9 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(1.1 * MINUTE)
  expect(silent()).toBe(true)
})

it.each([
  ['slept or its clock went forward', 60 * MINUTE],
  ['had its clock set back', -60 * MINUTE]
])('counts anew once the computer %s', (_what, jump) => {
  const { silent } = runningTurn()
  vi.advanceTimersByTime(9.5 * MINUTE)
  vi.setSystemTime(Date.now() + jump)
  vi.advanceTimersByTime(10 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(MINUTE)
  expect(silent()).toBe(true)
  vi.setSystemTime(Date.now() + jump)
  vi.advanceTimersByTime(MINUTE)
  expect(silent()).toBe(false)
})

it('leaves a long command alone and counts anew from its result', () => {
  const { send, silent } = runningTurn()
  send(command)
  vi.advanceTimersByTime(45 * MINUTE)
  expect(silent()).toBe(false)
  send(commandDone)
  vi.advanceTimersByTime(9 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(2 * MINUTE)
  expect(silent()).toBe(true)
})

it('still speaks in the turn after one whose command never returned', () => {
  const { send, ask, silent } = runningTurn()
  send(command)
  send(failed)
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  ask('prompt-2')
  vi.advanceTimersByTime(11 * MINUTE)
  expect(silent()).toBe(true)
})

it('keeps to a compaction while a background task reports', () => {
  const { send, line } = runningTurn()
  send({ type: 'system', subtype: 'status', status: 'compacting' })
  send({ type: 'system', subtype: 'task_progress', task_id: 'task-1', description: 'Building' })
  vi.advanceTimersByTime(30 * MINUTE)
  expect(line()).toEqual({ kind: 'description', text: 'Compacting the conversation' })
})

it('keeps to an announced retry, but not into the next turn', () => {
  const { send, ask, line, silent } = runningTurn()
  send(announcedRetry)
  vi.advanceTimersByTime(MINUTE)
  send({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } })
  vi.advanceTimersByTime(15 * MINUTE)
  expect(line()?.retry?.attempt).toBe(1)
  expect(silent()).toBe(false)
  // No idle in between, as an older Claude ends a turn.
  send(failed)
  ask('prompt-2')
  vi.advanceTimersByTime(11 * MINUTE)
  expect(silent()).toBe(true)
})

it('says nothing while the person is still on the page a question opened', () => {
  const { items, silent } = runningTurn()
  const turnItemId = items.find(({ body }) => body.kind === 'turn')!.itemId
  const page = (option: string, completedAt?: number): AgentJournalApprovalItem => ({
    kind: 'approval',
    title: 'Sign in',
    detail: null,
    options: [],
    subject: { kind: 'url', url: 'https://example.com/sign-in', completedAt },
    resolution: answer('resolved', option)
  })
  const row: AgentJournalRenderItem = {
    itemId: 'page',
    sequence: 9,
    revision: 1,
    observedAt: 0,
    turnScope: { kind: 'turn', turnItemId },
    body: page('open')
  }
  items.push(row)
  vi.advanceTimersByTime(30 * MINUTE)
  expect(silent()).toBe(false)
  row.body = page('open', 1)
  expect(silent()).toBe(true)
  row.body = page('decline')
  expect(silent()).toBe(true)
})

it('says nothing while a question without a tool waits, and counts anew from its answer', () => {
  const { items, journal, silent } = runningTurn()
  const question = (state: AgentJournalResolution['state']): AgentJournalApprovalItem => ({
    kind: 'approval',
    title: 'Which one?',
    detail: null,
    options: [],
    resolution: answer(state)
  })
  journal.handle({
    type: 'prompt',
    sessionId: 'orca',
    prompt: {
      promptKey: 'ask-1',
      requestId: 'request-1',
      toolUseId: 'request-1',
      toolName: 'example',
      kind: 'approval',
      input: {},
      suggestions: [],
      questionIds: [],
      settle: () => {},
      elicitation: {
        body: question('pending'),
        reply: () => ({ action: 'cancel' })
      }
    }
  })
  const card = items.at(-1)!
  expect(card.body).toMatchObject({ resolution: { state: 'pending' } })
  vi.advanceTimersByTime(30 * MINUTE)
  expect(silent()).toBe(false)
  journal.journalPrompts.resolve('ask-1')
  card.body = question('resolved')
  vi.advanceTimersByTime(9 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(2 * MINUTE)
  expect(silent()).toBe(true)
})

it('says nothing where the start of the turn is not loaded', () => {
  const { items, send, silent } = runningTurn()
  send(command)
  vi.advanceTimersByTime(11 * MINUTE)
  expect(silent()).toBe(false)
  // A window opened now loads only the newest rows, here none of the running command.
  items.splice(0)
  expect(silent()).toBe(false)
})

it('counts a turn taken over after a restart only from its next sign of life', () => {
  const before = runningTurn()
  before.send(announcedRetry)
  const { items, journal, send, silent } = chat()
  items.push(...before.items)
  journal.adoptKept({
    turn: {
      sessionId: 'claude-1',
      turnId: before.journal.currentTurnId!,
      startedAt: 0,
      userItemId: 'prompt'
    },
    tools: [],
    backgroundTasks: [],
    subagentLaunches: new Map()
  })
  journal.handle({
    type: 'options-reported',
    sessionId: 'orca',
    fence: 1,
    acquisitionGeneration: 'kept',
    reportedOptions: {}
  })
  vi.advanceTimersByTime(19 * MINUTE)
  expect(silent()).toBe(false)
  send(signOfLife)
  vi.advanceTimersByTime(9 * MINUTE)
  expect(silent()).toBe(false)
  vi.advanceTimersByTime(MINUTE)
  expect(silent()).toBe(true)
})

it('says nothing once the turn is over', () => {
  const { send, silent } = runningTurn()
  vi.advanceTimersByTime(11 * MINUTE)
  send({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1 })
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
  vi.advanceTimersByTime(30 * MINUTE)
  expect(silent()).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
