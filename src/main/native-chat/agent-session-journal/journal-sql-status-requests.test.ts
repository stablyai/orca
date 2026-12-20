import { expect, it } from 'vitest'
import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import { journalItemStatusMetadata } from './journal-item-status-metadata'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlRequestStatus } from './journal-sql-status-requests'

function statusAfter(...texts: string[]) {
  const db = new Database(':memory:')
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    const insert = db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      root, kind, message_role, command_entry, lifecycle_state, assistant_prose, turn_scope_kind,
      turn_id, turn_item_id, wire_version, payload_json
    ) VALUES('chat','epoch',?,?,1,?,0,1,1,?,?,?,?,?,?,?,'root',?,?)`)
    const bodies: AgentJournalItemBody[] = [
      { kind: 'turn', turnId: 'root', state: 'completed', outcome: 'success', userItemId: 'ask' },
      ...texts.map((text): AgentJournalItemBody => ({
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text }]
      }))
    ]
    bodies.forEach((body, index) => {
      const sequence = index + 1
      const itemId =
        index === 0
          ? 'root'
          : agentJournalItemKey({ provider: 'codex', threadId: 't', turnId: 'u', ordinal: index })
      const item: AgentJournalRenderItem = {
        itemId,
        sequence,
        revision: 1,
        observedAt: 0,
        body,
        turnScope: { kind: 'turn', turnItemId: 'root' }
      }
      insert.run(
        itemId,
        sequence,
        sequence,
        body.kind,
        ...journalItemStatusMetadata(item),
        body.kind === 'turn' ? body.turnId : null,
        AGENT_SESSION_ITEM_WIRE_VERSION,
        JSON.stringify(item)
      )
    })
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',?,1)`).run(bodies.length)
    return readJournalSqlRequestStatus(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
    )
  } finally {
    db.close()
  }
}

const MARKER = '::browser-complete{title="Checked the browser settings"}'

it('previews the reply before a Codex browser completion marker', () => {
  expect(statusAfter('All set.', MARKER).lastAssistantMessage).toBe('All set.')
})

it('treats multi-block quiet markers as quiet and keeps quietAnswer across a newer outside user row', () => {
  type Row = {
    itemId: string
    prompt?: number
    turnItemId: string | null
    scope: AgentJournalRenderItem['turnScope']
    body: AgentJournalItemBody
  }
  const run = (rows: Row[]) => {
    const db = new Database(':memory:')
    try {
      db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      const insert = db.prepare(`INSERT INTO journal_items(
        session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
        root, kind, message_role, command_entry, lifecycle_state, assistant_prose, turn_scope_kind,
        prompt, turn_id, turn_item_id, wire_version, payload_json
      ) VALUES('chat','epoch',?,?,1,?,0,1,1,?,?,?,?,?,?,?,?,?,?,?)`)
      rows.forEach((row, index) => {
        const sequence = index + 1
        const item: AgentJournalRenderItem = {
          itemId: row.itemId,
          sequence,
          revision: 1,
          observedAt: 0,
          body: row.body,
          turnScope: row.scope
        }
        insert.run(
          row.itemId,
          sequence,
          sequence,
          row.body.kind,
          ...journalItemStatusMetadata(item),
          row.prompt ?? 0,
          row.body.kind === 'turn' ? row.body.turnId : null,
          row.turnItemId,
          AGENT_SESSION_ITEM_WIRE_VERSION,
          JSON.stringify(item)
        )
      })
      db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
        VALUES('chat','folder:bot','epoch',?,1)`).run(rows.length)
      return readJournalSqlRequestStatus(
        new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
        undefined,
        true
      )
    } finally {
      db.close()
    }
  }

  const turnScope = (turnItemId: string) => ({ kind: 'turn' as const, turnItemId })
  const turn = (
    id: string,
    userItemId = `u-${id}`,
    scope: AgentJournalRenderItem['turnScope'] = turnScope(id)
  ): Row => ({
    itemId: id,
    turnItemId: id,
    scope,
    body: { kind: 'turn', turnId: id, state: 'completed', outcome: 'success', userItemId }
  })
  const reply = (id: string, turnItemId: string, ...texts: string[]): Row => ({
    itemId: id,
    turnItemId,
    scope: turnScope(turnItemId),
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: texts.map((text) => ({ type: 'text' as const, text }))
    }
  })
  const prompt = (id: string, text: string, turnItemId: string | null = null): Row => ({
    itemId: id,
    prompt: 1,
    turnItemId,
    scope: turnItemId ? turnScope(turnItemId) : { kind: 'thread' },
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  })

  expect(
    run([
      turn('t1'),
      reply('a1', 't1', 'Earlier.'),
      turn('t2'),
      reply('a2', 't2', 'NO_REPLY', 'NO_REPLY')
    ])
  ).toMatchObject({ quietAnswer: true, lastAssistantMessage: 'Earlier.' })

  const work: Row = {
    itemId: 'tool',
    turnItemId: 't',
    scope: turnScope('t'),
    body: { kind: 'tool-call', name: 'read', state: 'completed', input: {} }
  }
  expect(
    run([
      turn('t'),
      reply('progress', 't', 'Looking it up.'),
      work,
      reply('a', 't', 'First ', 'message.'),
      reply('b', 't', 'Second.'),
      reply(
        agentJournalItemKey({ provider: 'codex', threadId: 'chat', turnId: 't', ordinal: 5 }),
        't',
        MARKER
      )
    ]).botReplyCount
  ).toBe(2)

  const boundary: Row = {
    ...work,
    itemId: 'boundary',
    body: {
      kind: 'status',
      text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
      providerFrame: {
        ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
        payload: { head: '', byteLength: 0, digest: '', truncated: false }
      }
    }
  }
  const answer = reply('answer', 't', 'Full answer.')
  const quiet = reply('quiet', 't', 'NO_REPLY')
  expect(run([turn('t'), answer, boundary, work, quiet])).toMatchObject({
    lastAssistantMessage: 'Full answer.',
    botReplyCount: 1
  })
  expect(run([turn('t'), answer, work, quiet]).botReplyCount).toBeUndefined()
  expect(run([turn('t'), answer, boundary, work, reply('end', 't', 'Done.')]).botReplyCount).toBe(2)

  const outside = run([turn('t1'), reply('a1', 't1', 'NO_REPLY'), prompt('u2', 'Next mail')])
  expect(outside.quietAnswer).toBe(true)
  expect(outside.lastAssistantMessage).toBeUndefined()

  expect(
    run([turn('t1'), reply('a1', 't1', 'NO_REPLY'), prompt('u-s', 'Steer', 't1')]).quietAnswer
  ).toBeUndefined()
  expect(
    run([
      turn('t1'),
      reply('a1', 't1', 'NO_REPLY'),
      prompt('u-s', 'Steer', 't1'),
      prompt('u2', 'Mail')
    ]).quietAnswer
  ).toBeUndefined()

  // A skipped command turn (/compact) between the quiet turn and an outside user row must not mask t1.
  const afterCommand = run([
    turn('t1'),
    reply('a1', 't1', 'NO_REPLY'),
    {
      itemId: 'cmd-u',
      turnItemId: null,
      scope: { kind: 'thread' },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/compact' }],
        command: { name: 'compact' }
      }
    },
    turn('cmd-t', 'cmd-u', { kind: 'thread' }),
    prompt('u2', 'Next mail')
  ])
  expect(afterCommand.quietAnswer).toBe(true)
  expect(afterCommand.lastAssistantMessage).toBeUndefined()
})
