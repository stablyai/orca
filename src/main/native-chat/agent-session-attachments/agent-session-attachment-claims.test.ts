import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import {
  ensureAgentSessionAttachmentClaimTables,
  releaseAgentSessionAttachmentClaims
} from './agent-session-attachment-claims'

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

it('releases only the named session claims for discarded uploads', () => {
  const db = new Database(':memory:')
  databases.push(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const insert = db.prepare(
    'INSERT INTO agent_session_attachment_claims (upload_id, session_id, claimed_at) VALUES (?, ?, ?)'
  )
  insert.run('discarded', 'chat-a', 1)
  insert.run('shared', 'chat-a', 1)
  insert.run('discarded', 'chat-b', 1)

  expect(releaseAgentSessionAttachmentClaims(db, 'chat-a', ['discarded'])).toBe(1)
  expect(
    db
      .prepare(
        'SELECT upload_id, session_id FROM agent_session_attachment_claims ORDER BY upload_id, session_id'
      )
      .all()
  ).toEqual([
    { upload_id: 'discarded', session_id: 'chat-b' },
    { upload_id: 'shared', session_id: 'chat-a' }
  ])
})
