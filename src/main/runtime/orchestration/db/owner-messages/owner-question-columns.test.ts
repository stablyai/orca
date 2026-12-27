import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import SyncDatabase from '../../../../sqlite/sync-database'
import { OrchestrationDb } from '../orchestration-db'
import { OWNER_MESSAGE_SCHEMA_SQL } from './owner-message-store'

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
  earlier.exec(OWNER_MESSAGE_SCHEMA_SQL)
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
    expect(db.ownerMessages.listOpen().map((message) => message.id)).toEqual(['question_open'])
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
