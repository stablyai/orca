import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { readJournalSqlGoalContinues } from './journal-sql-goal-continues'

const target = { sessionId: 'chat', epoch: 'epoch' }

function goalItem(status: 'active' | 'complete'): AgentJournalRenderItem {
  return {
    itemId: 'goal:1',
    revision: status === 'active' ? 1 : 2,
    sequence: status === 'active' ? 1 : 2,
    observedAt: 10,
    body: {
      kind: 'status',
      text: 'Keep working',
      threadGoal: {
        state: 'set',
        goal: {
          objective: 'Keep working',
          status,
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: 10,
          updatedAt: 10
        },
        ...(status === 'active' ? { continues: true as const, continuedAt: 10 } : {})
      }
    }
  }
}

it('requires a live generation inside the current provider context', () => {
  const { db } = openJournalDomainDatabase(':memory:')
  try {
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: goalItem('active'),
        hidden: false,
        ownerFence: 4
      })
    })

    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], 4)).not.toBeNull()
    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], null)).toBeNull()
    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], 5)).not.toBeNull()
    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], 5, undefined, 5)).toBeNull()
    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], 4, 4)).toBeNull()
    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], 4, 3)).not.toBeNull()

    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: goalItem('complete'),
        hidden: false,
        ownerFence: 4
      })
    })
    expect(readJournalSqlGoalContinues(db, ['chat', 'epoch'], 4)).toBeNull()
  } finally {
    db.close()
  }
})
