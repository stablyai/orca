import {
  latestNativeChatUsageLimitCut,
  nativeChatUsageLimitOfRow
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { readJournalSqlUsageLimitCut } from '../../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { JournalSqlScope } from '../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../../../native-chat/agent-session-journal/status/journal-sql-status-context'
import type { ClaudeStartedSend } from '../claude-structured-dispatch-state'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  openStopJournal,
  target
} from '../../../native-chat/agent-session-journal/stops/journal-stop-writer.test-fixture'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'

const NOW = 1_800_000_000_000
const SESSION = 'claude-session-1'
let journal: ReturnType<typeof openStopJournal>
beforeEach(() => {
  vi.useFakeTimers()
  journal = openStopJournal()
})
afterEach(() => {
  journal.close()
  vi.useRealTimers()
})

function claudeJournalSend() {
  vi.setSystemTime(NOW - 60_000)
  const translator = createClaudeJournalTranslator({ sink: journal.sink })
  return (
    message: Record<string, unknown>,
    observedAt: number,
    facts?: { startsTurn?: true; startedSend?: ClaudeStartedSend; clientMessageId?: string }
  ) => {
    vi.setSystemTime(observedAt)
    translator.handle({
      type: 'message',
      sessionId: 'chat-1',
      observedAt,
      message: { session_id: SESSION, parent_tool_use_id: null, ...message },
      ...facts
    })
  }
}

/** A running Claude turn, and its id as the journal names it. */
function claudeTurn() {
  const send = claudeJournalSend()
  send(
    {
      type: 'user',
      uuid: 'prompt-1',
      message: { role: 'user', content: [{ type: 'text', text: 'fix the build' }] }
    },
    NOW - 60_000,
    { startsTurn: true }
  )
  const turnId = turnOf()?.turnId
  if (!turnId) {
    throw new Error('the prompt opened no turn')
  }
  return { send, turnId }
}

const turnOf = () =>
  journal
    .items()
    .map((item) => readAgentJournalTurn(item.body))
    .find(Boolean)

// An error Claude reports for the turn; not an abort, so the Stop rule decides how it reads.
const errorResult = {
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  num_turns: 1,
  result: 'API Error: 500 Internal server error'
}

const RESET = NOW + 60_000
const fableReport = {
  status: 'rejected',
  rateLimitType: 'seven_day_overage_included',
  resetsAt: RESET / 1000
}
const fableQuota = {
  type: 'assistant',
  uuid: 'quota',
  api_error: 'usage_limit_reached',
  message: { role: 'assistant', content: [{ type: 'text', text: 'Usage limit reached' }] }
}
const idle = { type: 'system', subtype: 'session_state_changed', state: 'idle' }
const fableBlocker = { provider: 'claude', scope: 'fableWeekly', resetsAt: RESET }

function quotaCuts() {
  const scope = new JournalSqlScope(journal.db, target.sessionId, target.epoch)
  return [
    latestNativeChatUsageLimitCut(journal.items(), []),
    readJournalSqlUsageLimitCut(new JournalSqlStatusContext(scope))
  ]
}

it.each([false, true])(
  'carries a pre-turn rejection through a send with echo %s and retires it at idle',
  (echo) => {
    const send = claudeJournalSend()
    const first = { startedSend: { clientMessageId: 'send-1' } }
    send({ type: 'rate_limit_event', rate_limit_info: fableReport }, NOW, first)
    expect(turnOf()).toBeUndefined()
    if (echo) {
      send(
        {
          type: 'user',
          uuid: 'provider-echo',
          message: { role: 'user', content: [{ type: 'text', text: 'prompt' }] }
        },
        NOW + 1,
        { startsTurn: true, clientMessageId: 'send-1' }
      )
    }
    send(fableQuota, NOW + 1, echo ? undefined : first)
    send(idle, NOW + 2)
    for (const cut of quotaCuts()) {
      expect(cut).toMatchObject({ blockers: [fableBlocker] })
    }
    send({ ...fableQuota, uuid: 'next-quota' }, NOW + 3, {
      startedSend: { clientMessageId: 'send-2' }
    })
    send(idle, NOW + 4)
    for (const cut of quotaCuts()) {
      expect(cut).toMatchObject({ turnEndedAt: NOW + 4 })
      expect(cut?.blockers).toBeUndefined()
    }
  }
)

it('attributes a new send’s pre-echo rejection while the previous display turn is open', () => {
  const { send } = claudeTurn()
  send({ type: 'system', subtype: 'init' }, NOW)
  send({ type: 'rate_limit_event', rate_limit_info: fableReport }, NOW + 1, {
    startedSend: { clientMessageId: 'send-b' }
  })
  expect(turnOf()?.turnId).toBe('prompt-1')
  send(
    {
      type: 'user',
      uuid: 'echo-b',
      message: { role: 'user', content: [{ type: 'text', text: 'second prompt' }] }
    },
    NOW + 2,
    { startsTurn: true, clientMessageId: 'send-b' }
  )
  send(fableQuota, NOW + 3)
  send(idle, NOW + 4)
  const turnItemId = journal
    .items()
    .find((item) => readAgentJournalTurn(item.body)?.turnId === 'echo-b')?.itemId
  expect(turnItemId).toBeDefined()
  for (const cut of quotaCuts()) {
    expect(cut).toMatchObject({ turnItemId, blockers: [fableBlocker], resetsAt: RESET })
  }
})

it('keeps an empty-parent child rejection out of a root 500 failure cut', () => {
  const { send } = claudeTurn()
  send(
    { ...fableQuota, parent_tool_use_id: '', api_error_params: { rate_limit_info: fableReport } },
    NOW
  )
  send({ ...errorResult, api_error_status: 500 }, NOW + 1)
  expect(turnOf()?.outcome).toBe('failure')
  expect(quotaCuts()).toEqual([null, null])
})

// PR #71046: quota idle added a redundant resolved job and two SELECTs to an already-saved turn.
it.each([
  [false, 1, false],
  [true, 1, false],
  [false, 2000, false],
  [true, 2000, false],
  [false, 2, true],
  [true, 2, true]
])('preserves idle quota (%s, %i, %s)', (reject, delay, allowed) => {
  const failureJobs = vi.spyOn(journal.sink, 'tryReviseResolvedItem')
  const { send } = claudeTurn()
  journal.reject(reject)
  const rate_limit_info = {
    status: 'rejected',
    rateLimitType: 'five_hour',
    resetsAt: NOW / 1000 + 1
  }
  send({ ...fableQuota, api_error_params: { rate_limit_info } }, NOW)
  journal.reject(false)
  expect(journal.items().some((item) => nativeChatUsageLimitOfRow(item) !== null)).toBe(!reject)
  if (allowed) {
    send(
      { type: 'rate_limit_event', rate_limit_info: { ...rate_limit_info, status: 'allowed' } },
      NOW + 1
    )
  }
  failureJobs.mockClear()
  const prepare = vi.spyOn(journal.db, 'prepare')
  send(idle, NOW + delay)
  const selects = prepare.mock.calls.filter(([sql]) => /^\s*SELECT\b/i.test(sql)).length
  prepare.mockRestore()
  expect(
    failureJobs.mock.calls.filter(([, resolution]) => resolution.kind === 'turn-failure')
  ).toHaveLength(reject ? 1 : 0)
  if (!reject) {
    expect(selects).toBe(18)
  }
  for (const cut of quotaCuts()) {
    expect(cut).toMatchObject({
      blockers: [{ provider: 'claude', scope: '5h', resetsAt: NOW + 1000 }]
    })
  }
})

it('keeps the saved refusal when a failed result arrives after its reset', () => {
  const { send } = claudeTurn()
  const resetsAt = NOW + 1000
  const rate_limit_info = { ...fableReport, rateLimitType: 'five_hour', resetsAt: resetsAt / 1000 }
  send({ ...fableQuota, api_error_params: { rate_limit_info } }, NOW)
  send(errorResult, NOW + 2000)
  const expected = { resetsAt, blockers: [{ provider: 'claude', scope: '5h', resetsAt }] }
  expect(quotaCuts()).toMatchObject([expected, expected])
})
