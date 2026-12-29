import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'

let directory: string | undefined
afterEach(() => {
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('keeps the messages an earlier build stored, each in the state its closing meant', () => {
  directory = mkdtempSync(join(tmpdir(), 'owner-messages-'))
  const path = join(directory, 'orchestration.db')
  const earlier = new SyncDatabase(path)
  earlier.exec(`CREATE TABLE owner_messages (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, worktree_id TEXT, pane_key TEXT, orca_session_id TEXT,
    title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
    closed_at INTEGER, agent TEXT, model TEXT, closed_by TEXT)`)
  const insert = earlier.prepare(
    `INSERT INTO owner_messages (id, kind, pane_key, title, body, created_at, closed_at, closed_by)
     VALUES (?, ?, 'tab_a:leaf', ?, '', 100, ?, ?)`
  )
  insert.run('question_open', 'question', 'Merge now?', null, null)
  insert.run('note_cleared', 'note', 'Done', 200, 'owner')
  insert.run('question_removed', 'question', 'Rebase?', 300, 'agent')
  earlier.close()

  const db = new OrchestrationDb(path)
  try {
    expect(db.ownerMessages.listOpen(1_000_000).messages.map((message) => message.id)).toEqual([
      'question_open'
    ])
    expect(db.ownerMessages.get('question_open')).toMatchObject({
      state: 'open',
      revision: 1,
      updatedAt: 100,
      replies: null
    })
    expect(db.ownerMessages.get('note_cleared')).toMatchObject({ state: 'read', updatedAt: 200 })
    expect(db.ownerMessages.get('question_removed')).toMatchObject({ state: 'removed' })
  } finally {
    db.close()
  }
})
