import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { usageLimitContinueTag } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  latestNativeChatUsageLimitCut,
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
  nativeChatUsageLimitOfRow,
  nativeChatUsageLimitCutNeedsOlderRows
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  readJournalSqlUsageLimitCut,
  readJournalSqlUsageLimitCutBounded
} from '../../../native-chat/agent-session-journal/journal-sql-status-cuts'
import { JournalSqlScope } from '../../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from '../../../native-chat/agent-session-journal/status/journal-sql-status-context'
import type { ClaudeStartedSend } from '../claude-structured-dispatch-state'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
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
const fableQuota = {
  type: 'assistant',
  uuid: 'quota',
  api_error: 'usage_limit_reached',
  message: { role: 'assistant', content: [{ type: 'text', text: 'Usage limit reached' }] }
}
const idle = { type: 'system', subtype: 'session_state_changed', state: 'idle' }

function quotaCuts() {
  const scope = new JournalSqlScope(journal.db, target.sessionId, target.epoch)
  return [
    latestNativeChatUsageLimitCut(journal.items(), []),
    readJournalSqlUsageLimitCut(new JournalSqlStatusContext(scope))
  ]
}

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

it.each(['open', 'steered', 'two unsent Continues'] as const)(
  'reads the limit through a command report (%s)',
  (scenario) => {
    const { send } = claudeTurn()
    const task = { type: 'system', task_id: 'task', tool_use_id: 'cmd' }
    const call = {
      type: 'tool_use',
      id: 'cmd',
      name: 'Bash',
      input: { command: 'sleep 5', run_in_background: true }
    }
    send(
      { type: 'assistant', uuid: 'launch', message: { role: 'assistant', content: [call] } },
      NOW - 100
    )
    send(
      { ...task, subtype: 'task_started', task_type: 'local_bash', description: 'sleep' },
      NOW - 50
    )
    send(fableQuota, NOW)
    send(idle, NOW + 1)
    const before = quotaCuts()
    expect(before).toMatchObject([{ turnEndedAt: NOW + 1 }, { turnEndedAt: NOW + 1 }])
    if (scenario === 'two unsent Continues') {
      const tag = usageLimitContinueTag(before[1]!)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
      }
      for (const attempt of [1, 2]) {
        const clientMessageId = `${NOW + attempt}-${tag}0000000000000000`
        journal.sink.appendItem({ provider: 'orca', clientMessageId }, body, {
          turnScope: { kind: 'thread' }
        })
        const payload = {
          clientMessageId,
          origin: 'host',
          handoverRecorded: true,
          dispatchState: 'rejected',
          rejection: { kind: 'hostRestarted' }
        }
        journal.db
          .prepare(`INSERT INTO journal_submission_attempts(
            session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,
            submitted_at,accepted_sequence,request_failure,fingerprint,dispatch_state,payload_json
          ) SELECT session_id,epoch,?,sequence,0,1,item_id,ordinal,?,sequence,1,'fp','rejected',?
            FROM journal_items WHERE item_id=?`)
          .run(
            clientMessageId,
            NOW,
            JSON.stringify(payload),
            agentJournalSubmissionKey(clientMessageId)
          )
      }
    }
    send({ type: 'system', subtype: 'init', uuid: 'cycle' }, NOW + 2)
    send(
      {
        ...task,
        subtype: 'task_notification',
        uuid: 'notice',
        status: 'completed',
        summary: 'done'
      },
      NOW + 2
    )
    const steer = scenario === 'steered'
    if (steer) {
      const report = journal
        .items()
        .find((item) => readAgentJournalTurn(item.body)?.turnId === 'notice')!
      journal.sink.appendItem(
        { provider: 'legacy', agent: 'claude', sessionId: SESSION, recordId: 'steer' },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Do something else' }] },
        { turnScope: { kind: 'turn', turnItemId: report.itemId } }
      )
    }
    send(
      {
        type: 'assistant',
        uuid: 'report',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Finished' }] }
      },
      NOW + 3
    )
    send(
      { type: 'result', subtype: 'success', uuid: 'result', is_error: false, result: 'Finished' },
      NOW + 4
    )
    if (scenario === 'two unsent Continues') {
      const scope = new JournalSqlScope(journal.db, target.sessionId, target.epoch)
      expect(readJournalSqlUsageLimitCut(new JournalSqlStatusContext(scope))).toBeNull()
      expect(scope.work.rows).toBeLessThanOrEqual(7)
      return
    }
    expect(quotaCuts()).toEqual(steer ? [null, null] : before)
    const items = journal.items()
    const reportIndex = items.findIndex(
      (item) => readAgentJournalTurn(item.body)?.turnId === 'notice'
    )
    const report = items[reportIndex]!
    const latest = {
      itemId: report.itemId,
      observedAt: report.observedAt,
      turn: readAgentJournalTurn(report.body)!
    }
    expect
      .soft(nativeChatUsageLimitCutNeedsOlderRows(items.slice(reportIndex), [], latest))
      .toBe(!steer)
    expect(nativeChatUsageLimitCutNeedsOlderRows(items, [], latest)).toBe(false)
    if (!steer) {
      const scope = new JournalSqlScope(journal.db, target.sessionId, target.epoch)
      expect(
        readJournalSqlUsageLimitCutBounded(new JournalSqlStatusContext(scope), 4).bounded
      ).toBe(true)
    }
  }
)
