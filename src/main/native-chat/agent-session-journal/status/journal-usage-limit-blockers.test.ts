import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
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
