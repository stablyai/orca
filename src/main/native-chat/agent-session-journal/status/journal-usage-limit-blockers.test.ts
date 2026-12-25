import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  detectClaudeTerminalUsageLimit,
  detectCodexTerminalUsageLimit
} from '../../../runtime/terminal/recovery/terminal-usage-limit-detect'
import { normalizeMainAgentStatusField } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  mergeCodexRolloutRateLimits,
  readTurnEnd
} from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import { expect, it, vi } from 'vitest'
import { ClaudeUsageLimits } from '../../../claude/structured/journal/claude-usage-limits'
import { CodexUsageLimits } from '../../../codex/structured/catalog/codex-usage-limits'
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
import { readAgentSessionUsageLimit } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'

const at = 1_799_000_000_000
const reset = at + 60_000

function roundTrip(failure: AgentSessionFailureFact, expected: object) {
  const db = new Database(':memory:')
  const target = { sessionId: 'chat', epoch: 'epoch' }
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',2,1)`)
    const bodies: AgentJournalItemBody[] = [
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
    runJournalTransaction(db, () =>
      bodies.forEach((body, index) => {
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId: index ? 'notice' : 'turn',
            sequence: index + 1,
            revision: 1,
            observedAt: at,
            turnScope: index ? { kind: 'turn', turnItemId: 'turn' } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      })
    )
    const full = readJournalDomainItems(db, target, {
      kind: 'items-by-kind',
      kinds: ['turn', 'status'],
      afterOrdinal: -1,
      limit: 10
    })
    expect(full.kind).toBe('items-by-kind')
    if (full.kind !== 'items-by-kind') {
      return
    }
    const cut = { turnItemId: 'turn', turnEndedAt: at, ...expected }
    expect(latestNativeChatUsageLimitCut(full.items, [])).toEqual(cut)
    expect(latestUnresolvedNativeChatUsageLimitCut(full.items, [])).toEqual(cut)
    const state = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
    expect(readJournalSqlUsageLimitCut(state)).toEqual({ ...cut, chain: 0, fence: 1 })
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
    ...['seven_day_opus', 'seven_day_sonnet'].map((type) => ({
      types: [type],
      expected: { blockers: [ordinary], window: 'weeklyModel', resetsAt: reset }
    })),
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

it('keeps a Codex monthly blocker and legacy rows distinct in the same stored format', () => {
  const limits = new CodexUsageLimits(() => at)
  limits.observe('notification:account/rateLimits/updated', {
    rateLimits: { planType: 'free', primary: { usedPercent: 100 } }
  })
  roundTrip(limits.failure({ error: { codexErrorInfo: 'usageLimitExceeded' } })!, {
    blockers: [{ provider: 'codex', scope: 'window', minutes: 43200 }]
  })
  roundTrip(
    { kind: 'usageLimitReached', usageLimit: { window: 'weekly', resetsAt: reset } },
    {
      window: 'weekly',
      resetsAt: reset
    }
  )
  const blocker = { provider: 'codex', scope: 'window', minutes: 300 }
  expect(
    readAgentSessionUsageLimit({ blockers: Array.from({ length: 9 }, () => ({ ...blocker })) })
  ).toBeUndefined()
  expect(
    readAgentSessionUsageLimit({ blockers: [blocker, { ...blocker, minutes: -1 }] })
  ).toBeUndefined()
})

it('preserves definitive terminal evidence through the main-agent status decoder', () => {
  const row = {
    paneKey: 'pane',
    state: 'done',
    prompt: '',
    connectionId: null,
    receivedAt: at,
    stateStartedAt: at
  } as const
  const mainAgent = { state: 'done', outcome: 'failure', stateStartedAt: at } as const
  const detectClaude = (message: string) =>
    detectClaudeTerminalUsageLimit(
      {
        ...row,
        mainAgent: { ...mainAgent, failure: { error: 'rate_limit', message } }
      },
      at
    )
  expect(detectClaude("You've hit your session limit")).toEqual({
    window: 'session',
    blockers: [{ provider: 'claude', scope: '5h' }]
  })
  expect(detectClaude("You've hit your session limit.")).toEqual({
    window: 'session',
    blockers: [{ provider: 'claude', scope: '5h' }]
  })
  expect(detectClaude("Proxy: You've hit your weekly limit (HTTP 503)")).toBeNull()
  const jan = Date.parse('2026-01-15T12:00:00.000Z')
  const janReset = Date.parse('2026-01-15T13:30:00.000Z')
  expect(
    detectClaudeTerminalUsageLimit(
      {
        ...row,
        mainAgent: {
          ...mainAgent,
          stateStartedAt: jan,
          failure: {
            error: 'rate_limit',
            message:
              "API Error: Request rejected (429) · Example Gateway: Claude Code: You've hit your 5-hour limit · resets 1:30pm (UTC) (HTTP 429, rate_limit_error)"
          }
        }
      },
      jan
    )
  ).toEqual({
    window: 'session',
    resetsAt: janReset,
    blockers: [{ provider: 'claude', scope: '5h', resetsAt: janReset }]
  })
  expect(detectClaude("You've hit your session or weekly limit")).toBeNull()
  const limits = mergeCodexRolloutRateLimits(undefined, {
    type: 'event_msg',
    payload: {
      type: 'token_count',
      rate_limits: {
        plan_type: 'go',
        primary: { used_percent: 100, resets_at: reset / 1000 }
      }
    }
  })
  const end = readTurnEnd(
    {
      type: 'event_msg',
      timestamp: new Date(at).toISOString(),
      payload: {
        type: 'turn_complete',
        turn_id: 't',
        error: { codex_error_info: 'usage_limit_exceeded' }
      }
    },
    limits
  )
  const normalized = normalizeMainAgentStatusField({ ...mainAgent, failure: end?.failure })
  expect(detectCodexTerminalUsageLimit({ ...row, mainAgent: normalized }, at)).toEqual({
    blockers: [{ provider: 'codex', scope: 'window', minutes: 43200, resetsAt: reset }],
    resetsAt: reset
  })
})

it('uses the local fallback for one attributable terminal window only', () => {
  vi.stubEnv('TZ', 'UTC')
  try {
    const startedAt = Date.UTC(2026, 11, 16, 12)
    const window = { provider: 'codex', scope: 'window', minutes: 300 } as const
    const detect = (blockers: readonly unknown[]) =>
      detectCodexTerminalUsageLimit(
        {
          paneKey: 'pane',
          state: 'done',
          prompt: '',
          connectionId: null,
          receivedAt: startedAt,
          stateStartedAt: startedAt,
          mainAgent: normalizeMainAgentStatusField({
            state: 'done',
            outcome: 'failure',
            stateStartedAt: startedAt,
            failure: {
              error: 'usage_limit_exceeded',
              message: 'Please try again at 3:05 PM.',
              usageLimit: { blockers }
            }
          })
        },
        startedAt
      )
    expect(detect([window])).toEqual({
      window: 'session',
      resetsAt: 1797433560000,
      blockers: [{ ...window, resetsAt: 1797433560000 }]
    })
    const weekly = { ...window, minutes: 10080 }
    expect(detect([window, weekly])).toEqual({ blockers: [weekly, window] })
  } finally {
    vi.unstubAllEnvs()
  }
})
