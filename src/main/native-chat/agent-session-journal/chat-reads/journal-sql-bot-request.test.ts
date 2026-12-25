import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionStatusState } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_SESSION_ITEM_WIRE_VERSION } from '../../agent-session-wire/publication/history/agent-session-item-presentation-contract'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../database/journal-domain-schema-001'
import { journalItemStatusMetadata } from '../items/journal-item-status-metadata'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from '../status/journal-sql-status-context'
import { readJournalSqlRequestStatus } from '../status/journal-sql-status-requests'

const person: AgentJournalItemBody = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Look into the streaming bug' }],
  origin: 'connector',
  asker: {
    source: 'slack',
    userId: 'U1',
    name: 'Ana',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    via: undefined
  }
}

const automation: AgentJournalItemBody = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Sweep every plugin repo and file what changed.' }],
  origin: 'automation-run',
  automationRun: {
    runId: 'run-1',
    automation: {
      id: 'auto-1',
      name: 'Hourly plugin review',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=HOURLY',
      workspaceId: null
    },
    trigger: 'scheduled',
    instructionsLength: 46
  }
}

const restart: AgentJournalItemBody = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Orca restarted. Resume the original unfinished request.' }],
  origin: 'restart-continuation'
}

function items(bodies: readonly AgentJournalItemBody[]): AgentJournalRenderItem[] {
  return bodies.map((body, index) => ({
    itemId: `u${index}`,
    sequence: index + 1,
    revision: 1,
    observedAt: 0,
    body,
    turnScope: { kind: 'unknown' }
  }))
}

function sqlBotRequest(rows: readonly AgentJournalRenderItem[]) {
  const db = new Database(':memory:')
  try {
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    const insert = db.prepare(`INSERT INTO journal_items(
      session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
      root, kind, message_role, command_entry, lifecycle_state, assistant_prose, turn_scope_kind,
      prompt, turn_id, turn_item_id, wire_version, payload_json
    ) VALUES('chat','epoch',?,?,1,?,0,1,1,?,?,?,?,?,?,1,NULL,NULL,?,?)`)
    for (const item of rows) {
      insert.run(
        item.itemId,
        item.sequence,
        item.sequence,
        item.body.kind,
        ...journalItemStatusMetadata(item),
        AGENT_SESSION_ITEM_WIRE_VERSION,
        JSON.stringify(item)
      )
    }
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','folder:bot','epoch',?,1)`).run(rows.length)
    const context = new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch'))
    return readJournalSqlRequestStatus(context, undefined, true).botLatestRequest
  } finally {
    db.close()
  }
}

const arrayBotRequest = (rows: AgentJournalRenderItem[]) =>
  projectStructuredAgentSessionStatusState(rows, [], undefined, undefined, undefined, true).summary
    .botLatestRequest

it("names a bot chat's newest person or automation request, skipping Orca's own, in both reads", () => {
  const cases: [AgentJournalItemBody[], unknown][] = [
    [[person, automation, restart], { from: 'automation', name: 'Hourly plugin review' }],
    [
      [automation, person, restart],
      { from: 'person', text: 'Look into the streaming bug', name: 'Ana' }
    ],
    [[restart], null]
  ]
  for (const [bodies, expected] of cases) {
    const rows = items(bodies)
    expect(sqlBotRequest(rows)).toEqual(expected)
    expect(arrayBotRequest(rows)).toEqual(expected)
  }
})
