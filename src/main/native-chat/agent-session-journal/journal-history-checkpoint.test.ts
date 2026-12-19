import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import Database from '../../sqlite/sync-database'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import {
  exportHistoryCheckpoint,
  historyCheckpointBase,
  installHistoryCheckpoint
} from './journal-history-checkpoint'

it('restores a completed message once and rejects a replacement that has moved past its base', () => {
  const target = { workspaceId: 'workspace-1', sessionId: 'chat' }
  const epoch = 'epoch'
  const record = agentSessionRecordFixture({
    sessionId: target.sessionId,
    providerHandleChain: [
      {
        linkId: 'link',
        handle: { agent: 'claude', transport: 'claude-sdk', nativeId: 'native' },
        origin: 'created',
        mintedAtFence: 1,
        observedAt: 1
      }
    ]
  })
  const itemId = agentJournalItemKey({ provider: 'claude', sessionId: 'native', uuid: 'reply' })
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare('INSERT INTO agent_session_records(session_id,record_json) VALUES(?,?)').run(
      target.sessionId,
      JSON.stringify(encodeAgentSessionRecord(record))
    )
    db.prepare('INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,?,?)').run(
      target.sessionId,
      target.workspaceId,
      epoch
    )
    const base = runJournalTransaction(db, () => historyCheckpointBase(db, target))
    const admitReply = (item: { itemId: string }) => item.itemId === itemId
    // Rolling back the source transaction leaves the database at the original disk checkpoint.
    db.exec('BEGIN IMMEDIATE')
    writeJournalDomainCurrentItem(
      db,
      { sessionId: target.sessionId, epoch },
      {
        item: {
          itemId,
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'completed reply' }]
          }
        },
        hidden: false,
        ownerFence: 1
      }
    )
    db.prepare('UPDATE journal_chat_state SET last_sequence=1 WHERE session_id=?').run(
      target.sessionId
    )
    const packet = exportHistoryCheckpoint(db, target, base, admitReply)
    db.exec('ROLLBACK')
    const install = () =>
      runJournalTransaction(db, () => installHistoryCheckpoint(db, target, packet, admitReply))
    expect(install()).toBe('installed')
    expect(install()).toBe('already-installed')
    const rows = db
      .prepare('SELECT item_id, payload_json FROM journal_items WHERE session_id=?')
      .all(target.sessionId)
    expect(rows.map((row) => row.item_id)).toEqual([itemId])
    expect(rows[0]?.payload_json).toContain('completed reply')
    const changed = { ...packet, through: packet.through + 1 }
    expect(() =>
      runJournalTransaction(db, () => installHistoryCheckpoint(db, target, changed, admitReply))
    ).toThrow('local changed')
  } finally {
    db.close()
  }
})
