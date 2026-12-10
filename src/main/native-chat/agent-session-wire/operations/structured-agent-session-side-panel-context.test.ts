import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from '../../agent-session-journal/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../../agent-session-journal/journal-domain-current-item'
import { runJournalTransaction } from '../../agent-session-journal/database/journal-database'
import { journalSqlReads } from '../../agent-session-journal/journal-sql-reads'
import { readJournalSqlPoint } from '../../agent-session-journal/journal-sql-point-read'
import {
  buildSidePanelParentContextDelta,
  resolveSidePanelCreateOptions
} from './structured-agent-session-side-panel-context'

function makeMessage(
  itemId: string,
  sequence: number,
  role: 'user' | 'assistant',
  text: string
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body: {
      kind: 'message',
      role,
      blocks: [{ type: 'text', text }]
    }
  }
}

function createParentJournal(items: AgentJournalRenderItem[], epoch = 'epoch-1') {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const lastSequence = items.at(-1)?.sequence ?? 0
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES('parent','workspace',?,?,1)`
  ).run(epoch, lastSequence)
  runJournalTransaction(db, () => {
    for (const item of items) {
      writeJournalDomainCurrentItem(
        db,
        { sessionId: 'parent', epoch },
        { item, hidden: false, ownerFence: 1 }
      )
    }
  })
  const reads = journalSqlReads(
    { point: async (request) => readJournalSqlPoint(db, request) },
    'parent'
  )
  return {
    journal: { reads },
    append(nextItems: AgentJournalRenderItem[]) {
      const nextLast = nextItems.at(-1)?.sequence ?? lastSequence
      runJournalTransaction(db, () => {
        for (const item of nextItems) {
          writeJournalDomainCurrentItem(
            db,
            { sessionId: 'parent', epoch },
            { item, hidden: false, ownerFence: 1 }
          )
        }
        db.prepare(
          `UPDATE journal_chat_state SET last_sequence = ? WHERE session_id = 'parent'`
        ).run(nextLast)
      })
    },
    close: () => db.close()
  }
}

describe('buildSidePanelParentContextDelta', () => {
  it('captures initial context, skips unchanged parent, sends only new delta on advance, and resets on epoch change', async () => {
    const parent = createParentJournal([
      makeMessage('u1', 1, 'user', 'Refactor auth middleware'),
      makeMessage('a1', 2, 'assistant', 'Moved token verification into verifyJwt.')
    ])
    try {
      const initial = await buildSidePanelParentContextDelta({ parentJournal: parent.journal })
      expect(initial?.kind).toBe('initial')
      expect(initial?.cursor).toEqual({ epoch: 'epoch-1', sequence: 2 })
      expect(initial?.text).toContain('Refactor auth middleware')
      expect(initial?.text).toContain('Moved token verification into verifyJwt.')

      const unchanged = await buildSidePanelParentContextDelta({
        parentJournal: parent.journal,
        lastSyncedCursor: initial!.cursor
      })
      expect(unchanged).toBeNull()

      parent.append([
        makeMessage('u2', 3, 'user', 'Now add rate limiting'),
        makeMessage('a2', 4, 'assistant', 'Added sliding-window limiter on /api.')
      ])
      const delta = await buildSidePanelParentContextDelta({
        parentJournal: parent.journal,
        lastSyncedCursor: initial!.cursor,
        parentWorking: true,
        runningTurnSequence: 3
      })
      expect(delta?.kind).toBe('delta')
      // Mid-turn sync keeps the committed cursor before the in-flight turn so later revisions re-sync.
      expect(delta?.cursor).toEqual({ epoch: 'epoch-1', sequence: 2 })
      expect(delta?.text).toContain('Now add rate limiting')
      expect(delta?.text).toContain('Added sliding-window limiter on /api.')
      expect(delta?.text).not.toContain('Refactor auth middleware')
      expect(delta?.text).toContain('currently running an in-progress turn')

      const settledDelta = await buildSidePanelParentContextDelta({
        parentJournal: parent.journal,
        lastSyncedCursor: delta!.cursor
      })
      expect(settledDelta?.kind).toBe('delta')
      expect(settledDelta?.cursor).toEqual({ epoch: 'epoch-1', sequence: 4 })
      expect(settledDelta?.text).toContain('Added sliding-window limiter on /api.')
    } finally {
      parent.close()
    }

    const clearedParent = createParentJournal(
      [makeMessage('u3', 1, 'user', 'Fresh topic after clear')],
      'epoch-2'
    )
    try {
      const reset = await buildSidePanelParentContextDelta({
        parentJournal: clearedParent.journal,
        lastSyncedCursor: { epoch: 'epoch-1', sequence: 4 }
      })
      expect(reset?.kind).toBe('initial')
      expect(reset?.cursor).toEqual({ epoch: 'epoch-2', sequence: 1 })
      expect(reset?.text).toContain('Fresh topic after clear')
    } finally {
      clearedParent.close()
    }
  })

  it('sends read-only framing on turn 1 even when parent is empty and locks side-panel permissions to ask', async () => {
    const emptyParent = createParentJournal([], 'epoch-0')
    try {
      const initial = await buildSidePanelParentContextDelta({ parentJournal: emptyParent.journal })
      expect(initial?.kind).toBe('initial')
      expect(initial?.text).toContain('Read-only side chat')
      expect(initial?.text).toContain('Never edit, create, or delete files')
    } finally {
      emptyParent.close()
    }

    for (const mode of ['full-access', 'auto', 'accept-edits', 'own']) {
      expect(
        resolveSidePanelCreateOptions({ parentSessionId: 'parent' }, undefined, {
          permissionMode: mode,
          model: 'claude-sonnet'
        })
      ).toEqual({ permissionMode: 'ask', model: 'claude-sonnet' })
    }
  })
})
