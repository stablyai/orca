import { describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { readJournalSqlPoint } from './journal-sql-point-read'

describe('readJournalSqlEditedFiles', () => {
  it('reads landed edits through SQLite index filters and updates cache when new edits arrive', () => {
    const db = new Database(':memory:')
    migrateJournalDomainSchema(db)
    const target = { sessionId: 'chat-1', epoch: 'epoch-1' }
    db.prepare(
      `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
       VALUES('chat-1','wt-1','epoch-1',4,1)`
    ).run()

    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'read-1',
          revision: 1,
          sequence: 1,
          observedAt: 1000,
          body: {
            kind: 'tool-call',
            name: 'Read',
            input: { file_path: 'src/read-only.ts' },
            state: 'completed'
          }
        },
        hidden: false,
        ownerFence: 1
      })
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'edit-1',
          revision: 1,
          sequence: 2,
          observedAt: 2000,
          body: {
            kind: 'tool-call',
            name: 'Edit',
            input: {
              file_path: '/repo/src/feature.ts',
              old_string: 'old',
              new_string: 'new'
            },
            state: 'completed'
          }
        },
        hidden: false,
        ownerFence: 1
      })
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'failed-1',
          revision: 1,
          sequence: 3,
          observedAt: 3000,
          body: {
            kind: 'tool-call',
            name: 'Write',
            input: { file_path: '/repo/src/failed.ts', content: 'x' },
            state: 'failed'
          }
        },
        hidden: false,
        ownerFence: 1
      })
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'diff-1',
          revision: 1,
          sequence: 4,
          observedAt: 4000,
          body: {
            kind: 'diff',
            path: 'src/from-acp.ts',
            patch: {
              head: '@@ -1 +1 @@\n-a\n+b',
              byteLength: 18,
              digest: 'a'.repeat(64),
              truncated: false
            }
          }
        },
        hidden: false,
        ownerFence: 1
      })
    })

    const first = readJournalSqlPoint(db, {
      sessionId: 'chat-1',
      operation: { kind: 'edited-files' }
    })
    expect(first).toEqual({
      kind: 'edited-files',
      editedFiles: [
        { path: 'src/from-acp.ts', editedAt: 4000 },
        { path: '/repo/src/feature.ts', editedAt: 2000 }
      ]
    })

    // Adding a new edit invalidates the per-session SQL cache cleanly.
    db.prepare(`UPDATE journal_chat_state SET last_sequence=5 WHERE session_id='chat-1'`).run()
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(db, target, {
        item: {
          itemId: 'agy-1',
          revision: 1,
          sequence: 5,
          observedAt: 5000,
          body: {
            kind: 'tool-call',
            name: 'write_file',
            input: { file_path: '/repo/src/new-file.ts', content: 'hello' },
            state: 'completed'
          }
        },
        hidden: false,
        ownerFence: 1
      })
    })

    const second = readJournalSqlPoint(db, {
      sessionId: 'chat-1',
      operation: { kind: 'edited-files' }
    })
    expect(second).toEqual({
      kind: 'edited-files',
      editedFiles: [
        { path: '/repo/src/new-file.ts', editedAt: 5000 },
        { path: 'src/from-acp.ts', editedAt: 4000 },
        { path: '/repo/src/feature.ts', editedAt: 2000 }
      ]
    })
  })
})
