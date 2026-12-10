import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './database/journal-domain-schema-001'
import { ensureJournalLookupIndexes } from './database/journal-submission-window-indexes'
import { journalItemStatusMetadata } from './journal-item-status-metadata'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlRequestStatus } from './journal-sql-status-requests'

function statusAfter(...messages: (string | AgentJournalItemBody)[]) {
  const db = new Database(':memory:')
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    ensureJournalLookupIndexes(db)
    const insert = db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      root, prompt, kind, message_role, command_entry, lifecycle_state, assistant_prose, turn_scope_kind,
      turn_id, turn_item_id, wire_version, payload_json
    ) VALUES('chat','epoch',?,?,1,?,0,1,1,?,?,?,?,?,?,?,?,'root',?,?)`)
    const bodies: AgentJournalItemBody[] = [
      { kind: 'turn', turnId: 'root', state: 'completed', outcome: 'success', userItemId: 'ask' },
      ...messages.map((message): AgentJournalItemBody =>
        typeof message === 'string'
          ? {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: message }]
            }
          : message
      )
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
        observedAt: 100 * sequence,
        body,
        turnScope: { kind: 'turn', turnItemId: 'root' }
      }
      insert.run(
        itemId,
        sequence,
        sequence,
        Number(body.kind === 'message' && body.role === 'user'),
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

it('dates messages by their journal row across subsequent tool activity', () => {
  const tool: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'Read',
    input: {},
    state: 'completed'
  }
  const prompt: AgentJournalItemBody = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Review this' }]
  }
  expect(statusAfter(tool).latestMessageAt).toBeUndefined()
  expect(statusAfter(prompt, tool).latestMessageAt).toBe(200)
  expect(statusAfter(prompt, 'Reviewed.', tool).latestMessageAt).toBe(300)
  expect(
    statusAfter(
      prompt,
      { kind: 'message', role: 'assistant', blocks: [{ type: 'image-ref', path: 'chart.png' }] },
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'tool-result', output: 'OK' }]
      }
    ).latestMessageAt
  ).toBe(300)
})
