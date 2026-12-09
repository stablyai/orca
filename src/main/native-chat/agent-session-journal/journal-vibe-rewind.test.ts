import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  JOURNAL_DOMAIN_ITEM_COLUMNS,
  journalDomainItemColumns
} from './journal-domain-item-read-columns'
import { previewJournalDatabase, insertPreviewRow } from './journal-preview-rows.test-support'
import { JournalSqlScope } from './journal-sql-scope'
import { planJournalDomainRewindCut } from './journal-domain-rewind-cut'
import { removeJournalDomainRewindSuffix } from './journal-domain-rewind-removal'

it.each(['chat', 'native'])(
  'removes the selected Vibe turn from %s history while preserving prior turns',
  (identitySessionId) => {
    const db = previewJournalDatabase()
    const key = (recordId: string) =>
      agentJournalItemKey({
        provider: 'legacy',
        agent: 'mistral-vibe',
        sessionId: identitySessionId,
        recordId
      })
    try {
      const rows: AgentJournalRenderItem[] = []
      for (const n of [1, 2]) {
        const turnId = `p:native:prompt%3A${n}`
        const turnItemId = key(`turn-lifecycle:${turnId}`)
        const userItemId = key(`item:p:native:input${n}`)
        rows.push({
          itemId: turnItemId,
          revision: 1,
          sequence: rows.length + 1,
          observedAt: 1,
          turnScope: { kind: 'turn', turnItemId },
          body: { kind: 'turn', turnId, state: 'completed', userItemId }
        })
        rows.push({
          itemId: userItemId,
          revision: 1,
          sequence: rows.length + 1,
          observedAt: 1,
          turnScope: { kind: 'turn', turnItemId },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `Question ${n}` }] }
        })
        rows.push({
          itemId: key(`item:p:native:reply${n}`),
          revision: 1,
          sequence: rows.length + 1,
          observedAt: 1,
          turnScope: { kind: 'turn', turnItemId },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: `Answer ${n}` }]
          }
        })
      }
      for (const row of rows) {
        insertPreviewRow(db, row)
        const columns = journalDomainItemColumns(row, JSON.stringify(row))
        db.prepare(
          `UPDATE journal_items SET ${JOURNAL_DOMAIN_ITEM_COLUMNS.map((column) => `${column}=?`).join(',')} WHERE session_id='chat' AND epoch='epoch' AND item_id=?`
        ).run(...columns.values, row.itemId)
      }
      const scope = new JournalSqlScope(db, 'chat', 'epoch')
      const selected = { itemId: rows[4].itemId, provider: 'mistral-vibe', nativeId: 'native' }
      expect(planJournalDomainRewindCut(scope, { ...selected, nativeId: 'other' })).toBeNull()
      const plan = planJournalDomainRewindCut(scope, selected)!
      expect(plan.cut).toEqual({
        floor: 0,
        providerItemId: rows[4].itemId,
        beforeTurnId: 'p:native:prompt%3A2',
        keptTurnId: null
      })
      db.exec('BEGIN')
      removeJournalDomainRewindSuffix(scope, plan.membership, 0, 7, 0, undefined)
      db.exec('COMMIT')
      expect(
        db
          .prepare('SELECT item_id FROM journal_items ORDER BY sequence')
          .all()
          .map((row) => row.item_id)
      ).toEqual(rows.slice(0, 3).map((row) => row.itemId))
    } finally {
      db.close()
    }
  }
)
