import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { selectUndeliveredMailOwnership } from './undelivered-inbox-query'

it('drops the superseded mail indexes on open, returns urgent mail in order, and fails when the named index is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-urgent-mail-index-'))
  const file = join(dir, 'orchestration.db')
  const openDbs: OrchestrationDb[] = []
  try {
    const initial = new OrchestrationDb(file)
    openDbs.push(initial)
    const run = initial.runs.createRun({
      objective: 'urgent index upgrade',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    initial.db.exec(`
      INSERT INTO messages (id, run_id, delivery_contract, from_handle, to_handle, subject, body, type, priority, read, delivered_at, pointer_enter_pending) VALUES
        ('msg_older_question', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'question', 'normal', 0, NULL, 0),
        ('msg_normal_held', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'status', 'normal', 0, NULL, 0),
        ('msg_question', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'question', 'normal', 0, NULL, 0),
        ('msg_urgent_status', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'status', 'urgent', 0, NULL, 0),
        ('msg_escalation', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'escalation', 'normal', 0, NULL, 0),
        ('msg_delivered', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'question', 'normal', 0, '2026-12-20T00:00:00Z', 0),
        ('msg_read', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:chat', 's', 'b', 'status', 'urgent', 1, NULL, 0),
        ('msg_other', '${run.id}', 'current_delivery', 'orca_session_id:peer', 'orca_session_id:other', 's', 'b', 'question', 'urgent', 0, NULL, 0);
      CREATE INDEX idx_messages_mail_wake_candidate ON messages(to_handle) WHERE read = 0;
      CREATE INDEX idx_messages_undelivered_urgent ON messages(to_handle, sequence)
        WHERE read = 0 AND delivered_at IS NULL AND pointer_enter_pending = 0
          AND delivery_contract = 'current_delivery' AND (type IN ('escalation', 'question') OR priority = 'urgent');
    `)
    openDbs.pop()?.close()

    const reopened = new OrchestrationDb(file)
    openDbs.push(reopened)
    const indexes = reopened.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'")
      .all()
      .map((row) => String(row.name))
    expect(indexes).toContain('idx_messages_undelivered_priority')
    expect(indexes).not.toContain('idx_messages_mail_wake_candidate')
    expect(indexes).not.toContain('idx_messages_undelivered_urgent')

    const urgent = () =>
      selectUndeliveredMailOwnership(reopened, 'orca_session_id:chat', undefined, {
        urgentOnly: true,
        limit: 50
      })
    expect(urgent().map((row) => [row.id, row.sequence])).toEqual([
      ['msg_urgent_status', 4],
      ['msg_older_question', 1],
      ['msg_question', 3],
      ['msg_escalation', 5]
    ])
    reopened.db.exec('DROP INDEX idx_messages_undelivered_priority')
    expect(urgent).toThrow(/idx_messages_undelivered_priority/)
  } finally {
    for (const db of openDbs) {
      db.close()
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
