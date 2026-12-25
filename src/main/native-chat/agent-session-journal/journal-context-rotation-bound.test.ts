import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './database/journal-domain-migrations'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './items/journal-domain-current-item'
import { readJournalDomainItems } from './history/journal-sql-item-reads'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

it('keeps context outside the bounded rotation window unknown while preserving full readers', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    const target = { sessionId: 'rotation', epoch: 'epoch' }
    db.prepare(
      'INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,200,1)'
    ).run(target.sessionId, 'folder:bot', target.epoch)
    for (let sequence = 1; sequence <= 140; sequence++) {
      const item: AgentJournalRenderItem = {
        itemId: `turn-${sequence}`,
        revision: 1,
        sequence,
        observedAt: sequence,
        turnScope: { kind: 'thread' },
        body: {
          kind: 'turn',
          turnId: `turn-${sequence}`,
          state: 'completed',
          ...(sequence === 1
            ? {
                contextUsage: {
                  used: {
                    kind: 'estimate',
                    capturedAt: 1,
                    usage: {
                      inputTokens: 200_000,
                      cacheCreationInputTokens: 0,
                      cacheReadInputTokens: 0,
                      outputTokens: 1
                    }
                  },
                  window: { tokens: 300_000, capturedAt: 1 }
                }
              }
            : {})
        }
      }
      runJournalTransaction(db, () =>
        writeJournalDomainCurrentItem(db, target, {
          item,
          ordinal: sequence,
          hidden: false,
          ownerFence: 1
        })
      )
    }
    expect(readJournalDomainItems(db, target, { kind: 'context-usage', maxRows: 128 })).toEqual({
      kind: 'context-usage',
      usage: {}
    })
    expect(readJournalDomainItems(db, target, { kind: 'context-usage' })).toMatchObject({
      kind: 'context-usage',
      usage: { used: { kind: 'estimate', capturedAt: 1 }, window: { tokens: 300_000 } }
    })
  } finally {
    db.close()
  }
})
