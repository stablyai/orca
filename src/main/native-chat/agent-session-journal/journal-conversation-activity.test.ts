import { describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import { ensureJournalTextTailTable } from './database/journal-text-tail-schema'
import { readJournalSqlDatabase } from './chat-reads/journal-sql-database-read'

describe('metadata-only conversation activity', () => {
  it('isolates replies by native ID and excludes hidden rows, subagents, tools, old epochs and context clears', () => {
    const db = new Database(':memory:')
    try {
      db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      ensureJournalTextTailTable(db)
      const ids = ['session1', 'session2']
      const head = db.prepare(
        "INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,'same','current')"
      )
      for (const id of ids) {
        head.run(id)
      }
      const item = db.prepare(
        "INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,kind,message_role,assistant_prose,root,hidden,context_clear,payload_json) VALUES(?,?,?,?,1,?,0,0,'message',?,?,?,?,?,?)"
      )
      function add(
        id: string,
        n: number,
        at: number,
        role: string,
        { epoch = 'current', root = 1, hidden = 0, prose = 1, clear = 0 } = {}
      ) {
        item.run(
          id,
          epoch,
          `msg${n}`,
          n,
          n,
          role,
          prose,
          root,
          hidden,
          clear,
          JSON.stringify({ observedAt: at, body: { blocks: [{ text: 'private-sentinel' }] } })
        )
      }
      add(ids[0], 1, 16, 'user')
      add(ids[0], 2, 25, 'assistant')
      add(ids[0], 3, 38, 'assistant', { root: 0 })
      add(ids[0], 4, 40, 'assistant', { hidden: 1 })
      add(ids[0], 5, 50, 'assistant', { epoch: 'old' })
      add(ids[0], 6, 60, 'assistant', { prose: 0 })
      add(ids[1], 2, 24, 'assistant')
      function read() {
        const result = readJournalSqlDatabase(db, {
          kind: 'conversation-activity',
          sessionIds: ids
        })
        if (result.kind !== 'conversation-activity') {
          throw new Error('unexpected')
        }
        return result.rows
      }
      const [a, b] = read()
      expect(a).toEqual({
        sessionId: ids[0],
        lastMessageAt: 25,
        latestReplyRevision: expect.stringMatching(/^[a-f0-9]{64}$/)
      })
      expect(b.lastMessageAt).toBe(24)
      expect(b.latestReplyRevision).not.toBe(a.latestReplyRevision)
      add(ids[0], 7, 70, 'user')
      expect(read()[0]).toEqual({ ...a, lastMessageAt: 70 })
      db.prepare(
        "UPDATE journal_items SET revision=2 WHERE session_id=? AND epoch='current' AND item_id='msg2'"
      ).run(ids[0])
      expect(read()[0].latestReplyRevision).not.toBe(a.latestReplyRevision)
      add(ids[0], 8, 80, 'system', { clear: 1 })
      expect(read()).toEqual([
        { sessionId: ids[0], lastMessageAt: null, latestReplyRevision: null },
        b
      ])
    } finally {
      db.close()
    }
  })
})
