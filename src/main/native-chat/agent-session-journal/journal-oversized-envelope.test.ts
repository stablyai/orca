import { describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { readJournalDomainHistoryPage } from './journal-domain-history-page'
import { migrateJournalDomainSchema } from './journal-domain-schema'

const target = { sessionId: 'chat', epoch: 'epoch' }

describe('oversized history SQLite envelope fallback', () => {
  it('replaces an over-budget first sequence group from its body-less envelope', () => {
    const db = new Database(':memory:')
    migrateJournalDomainSchema(db)
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',1,1)`
    ).run()
    runJournalTransaction(db, () => {
      for (let index = 0; index < 4; index += 1) {
        const item: AgentJournalRenderItem = {
          itemId: `huge-${index}`,
          revision: 1,
          sequence: 1,
          sequenceIndex: index,
          observedAt: index + 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'x'.repeat(600 * 1024) }],
            typedBy: { by: 'device', deviceId: 'dev-1' }
          },
          turnScope: { kind: 'thread' }
        }
        writeJournalDomainCurrentItem(db, target, {
          item,
          hidden: false,
          ownerFence: 1
        })
      }
    })
    try {
      const page = readJournalDomainHistoryPage(db, {
        sessionId: target.sessionId,
        direction: 'tail'
      })
      expect(page.ok).toBe(true)
      if (!page.ok) {
        return
      }
      expect(page.page.items).toHaveLength(4)
      for (const [index, entry] of page.page.items.entries()) {
        expect(entry).toMatchObject({
          itemId: `huge-${index}`,
          shortened: true,
          body: {
            kind: 'status',
            presentation: 'history-item-too-large',
            typedByOmitted: true
          }
        })
        expect(entry.body.kind === 'status' ? entry.body.originalBytes : 0).toBeGreaterThan(
          600 * 1024
        )
      }
    } finally {
      db.close()
    }
  })
})
