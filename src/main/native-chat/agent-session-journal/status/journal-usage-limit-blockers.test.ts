import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { codexUsageLimitFromSnapshot } from '#shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import { readAgentSessionUsageLimit } from '#shared/agent-session/failures/agent-session-usage-limit'
import { expect, it } from 'vitest'
import { ClaudeUsageLimits } from '../../../claude/structured/journal/claude-usage-limits'
import { runJournalTransaction } from '../database/journal-database'
import Database from '../../../sqlite/sync-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from '../journal-sql-status-cuts'
import { readJournalDomainItems } from '../history/journal-sql-item-reads'
import {
  latestNativeChatUsageLimitCut,
  latestUnresolvedNativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { queueUsageLimitApplies } from '../../../../renderer/src/components/native-chat/queue/structured-agent-session-queue-request'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'

const at = 1_799_000_000_000
const reset = at + 60_000

function roundTrip(
  failure: AgentSessionFailureFact,
  expected: object | undefined,
  order: ('limit' | AgentJournalSubmission)[] = ['limit']
) {
  const db = new Database(':memory:')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  try {
    migrateJournalDomainSchema(db)
    const limit: [AgentJournalItemBody, AgentJournalItemBody] = [
      { kind: 'turn', turnId: 't', state: 'completed', outcome: 'failure', completedAt: at },
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(failure, {
          provider: 'claude',
          agentName: 'Claude',
          surface: 'row'
        })
      }
    ]
    const rows: { itemId: string; body: AgentJournalItemBody }[] = []
    const submissions: AgentJournalSubmission[] = []
    for (const entry of order) {
      if (entry === 'limit') {
        rows.push({ itemId: 'turn', body: limit[0] }, { itemId: 'notice', body: limit[1] })
      } else {
        submissions.push(entry)
        rows.push({
          itemId: agentJournalSubmissionKey(entry.clientMessageId),
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: entry.clientMessageId }]
          }
        })
      }
    }
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,1)`).run(rows.length)
    runJournalTransaction(db, () =>
      rows.forEach(({ itemId, body }, index) => {
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            sequence: index + 1,
            revision: 1,
            observedAt: at,
            turnScope:
              body.kind === 'status' ? { kind: 'turn', turnItemId: 'turn' } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      })
    )
    const full = readJournalDomainItems(db, target, {
      kind: 'items-by-kind',
      kinds: ['turn', 'status', 'message'],
      afterOrdinal: -1,
      limit: rows.length
    })
    expect(full.kind).toBe('items-by-kind')
    if (full.kind !== 'items-by-kind') {
      return
    }
    const strict = latestNativeChatUsageLimitCut(full.items, submissions)
    const unresolved = latestUnresolvedNativeChatUsageLimitCut(full.items, submissions)
    if (expected) {
      const cut = { turnItemId: 'turn', turnEndedAt: at, ...expected }
      expect(strict).toEqual(cut)
      expect(unresolved).toEqual(cut)
      const state = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
      expect(readJournalSqlUsageLimitCut(state)).toEqual({ ...cut, chain: 0, fence: 1 })
    }
    return queueUsageLimitApplies(strict, unresolved, full.items, submissions, undefined, 'claude')
  } finally {
    db.close()
  }
}

it('round-trips Claude scoped and shared rejections independently of arrival order', () => {
  const fable = { provider: 'claude', scope: 'fableWeekly', resetsAt: reset }
  const session = { provider: 'claude', scope: '5h', resetsAt: reset }
  const weekly = { provider: 'claude', scope: '7d' }
  const ordinary = { provider: 'claude', scope: 'ordinaryWeekly', resetsAt: reset }
  const cases = [
    {
      types: ['seven_day_overage_included'],
      expected: { blockers: [fable], window: 'weeklyModel', resetsAt: reset }
    },
    ...['opus', 'sonnet'].map((model) => ({
      types: [`seven_day_${model}`],
      expected: { blockers: [{ ...ordinary, model }], window: 'weeklyModel', resetsAt: reset }
    })),
    // Both out at once are one blocker that names neither.
    {
      types: ['seven_day_opus', 'seven_day_sonnet'],
      expected: { blockers: [ordinary], window: 'weeklyModel', resetsAt: reset }
    },
    ...[false, true].map((reverse) => ({
      types: reverse
        ? ['five_hour', 'seven_day', 'seven_day_overage_included']
        : ['seven_day_overage_included', 'seven_day', 'five_hour'],
      expected: { blockers: [session, weekly, fable] }
    }))
  ]
  for (const { types, expected } of cases) {
    const limits = new ClaudeUsageLimits()
    const attempt = {}
    for (const rateLimitType of types) {
      limits.observe(
        {
          type: 'rate_limit_event',
          rate_limit_info: {
            status: 'rejected',
            rateLimitType,
            resetsAt: rateLimitType === 'seven_day' ? undefined : reset / 1000
          }
        },
        at,
        attempt
      )
    }
    const row = limits.result({}, at, true, { cause: 'quota' }, undefined, attempt)
    roundTrip(readAgentSessionFailureFact(row?.failure)!, expected)
  }
})

it('only looks past pending switches when an unanswered send races the queue limit', () => {
  const pending: AgentJournalSubmission = {
    clientMessageId: 'same',
    fence: 1,
    payloadFingerprint: 'input',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: at,
    resolvedAt: null,
    handoverRecorded: true,
    targetSelection: { agent: 'claude' }
  }
  const switching: AgentJournalSubmission = {
    ...pending,
    clientMessageId: 'switch',
    targetSelection: { agent: 'codex' }
  }
  const unknown: AgentJournalSubmission = { ...pending, dispatchState: 'unknown', handedOverAt: at }
  const returned: AgentJournalSubmission = {
    ...pending,
    clientMessageId: 'returned',
    dispatchState: 'rejected',
    queuedMessageId: 'card'
  }
  const holds = (...order: ('limit' | AgentJournalSubmission)[]) =>
    roundTrip({ kind: 'usageLimitReached', usageLimit: { resetsAt: reset } }, undefined, order)

  expect(holds('limit')).toBe(true)
  expect(holds('limit', pending)).toBe(false)
  expect(holds('limit', { ...pending, targetSelection: undefined })).toBe(false)
  expect(holds('limit', { ...switching, handedOverAt: at })).toBe(false)
  expect(holds('limit', switching, pending)).toBe(false)
  expect(holds('limit', unknown)).toBe(false)
  expect(holds('limit', switching)).toBe(true)
  expect(holds(unknown, 'limit', switching)).toBe(true)
  expect(holds('limit', unknown, switching)).toBe(false)
  expect(holds(unknown, 'limit', returned, switching)).toBe(true)
})

it('preserves Codex weekly reset beside credits and keeps pure credits resetless', () => {
  const weekly = { provider: 'codex', scope: 'window', minutes: 10080, resetsAt: reset }
  const credits = { provider: 'codex', scope: 'credits' }
  const expected = { blockers: [credits, weekly], window: 'weekly', resetsAt: reset }
  const combined = codexUsageLimitFromSnapshot(
    {
      secondary: { usedPercent: 100, minutes: 10080, resetsAt: reset / 1000 },
      reached: 'workspace_member_credits_depleted'
    },
    at
  )
  expect(combined).toEqual(expected)
  const textFallback = codexUsageLimitFromSnapshot(
    {
      secondary: { usedPercent: 100, minutes: 10080 },
      reached: 'workspace_owner_credits_depleted'
    },
    at,
    reset
  )
  expect(textFallback).toEqual(expected)
  // Persisted rows written without window/resetsAt heal on read.
  expect(readAgentSessionUsageLimit({ blockers: [weekly, credits] })).toEqual(expected)
  roundTrip({ kind: 'usageLimitReached', usageLimit: combined }, expected)

  const pureCredits = codexUsageLimitFromSnapshot(
    { reached: 'workspace_member_credits_depleted' },
    at,
    reset
  )
  const pureExpected = { blockers: [credits], window: 'credits' }
  expect(pureCredits).toEqual(pureExpected)
  roundTrip({ kind: 'usageLimitReached', usageLimit: pureCredits }, pureExpected)
})
