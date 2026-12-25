import { expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../database/journal-domain-schema-001'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlRequestStatus } from './journal-sql-status-requests'

it('seeks the next execution on upgraded journals without visiting intervening child turns', () => {
  const db = new Database(':memory:')
  try {
    // The baseline schema has no optional root-turn index.
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    const insert = db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      root, kind, message_role, assistant_prose, turn_id, turn_item_id, turn_scope_kind,
      wire_version, payload_json, queue_command_turn
    ) VALUES('chat','epoch',?,?,1,?,0,1,?,?,?,?,?,?,'turn',?,?,?)`)
    let sequence = 0
    const add = (
      itemId: string,
      body: AgentJournalItemBody,
      turnItemId = 'root',
      root = true,
      command = false
    ) => {
      sequence++
      const role = body.kind === 'message' ? body.role : null
      insert.run(
        itemId,
        sequence,
        sequence,
        Number(root),
        body.kind,
        role,
        Number(role === 'assistant'),
        body.kind === 'turn' ? body.turnId : null,
        turnItemId,
        AGENT_SESSION_ITEM_WIRE_VERSION,
        JSON.stringify({
          itemId,
          sequence,
          revision: 1,
          body,
          turnScope: { kind: 'turn', turnItemId }
        }),
        Number(command)
      )
    }
    const turn = (turnId: string): AgentJournalItemBody => ({
      kind: 'turn',
      turnId,
      state: 'completed',
      outcome: 'success',
      userItemId: 'request'
    })
    const assistant = (text: string): AgentJournalItemBody => ({
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    })
    add('root', turn('root'))
    add('report', assistant('Report.'))
    add('marker', assistant('NO_REPLY'))
    const marker = sequence
    add('command', turn('command'), 'command', true, true)
    add('after-marker-tool', {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: 'ls' },
      state: 'completed'
    })
    for (let index = 0; index < 100; index++) {
      const child = `child-${index}`
      add(child, turn(child), 'root', false)
    }
    add('next', turn('next'), 'next')
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,1)`).run(sequence)

    const prepare = vi.spyOn(db, 'prepare')
    const result = readJournalSqlRequestStatus(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      undefined,
      true
    )
    const nextSql = prepare.mock.calls
      .map(([sql]) => sql)
      .find((sql) => sql.includes('turn_id IS NOT NULL') && sql.includes('ORDER BY sequence ASC,'))
    expect(nextSql).toBeDefined()
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${nextSql}`)
      .all('chat', 'epoch', marker, 0, marker, 1)
      .map((row) => row.detail)
    expect(plan).toEqual([
      expect.stringContaining('SEARCH journal_items USING INDEX journal_items_teardown_turn')
    ])
    expect(result).toMatchObject({ lastAssistantMessage: 'Report.', quietAnswer: true })
  } finally {
    db.close()
  }
})
