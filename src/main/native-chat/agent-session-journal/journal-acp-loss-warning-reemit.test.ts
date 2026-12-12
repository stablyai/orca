import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  acpSessionNotRestoredItem,
  acpSessionNotRestoredRow
} from '../../acp/session/start/acp-session-reopen-failure'
import { createLegacyProviderTimelineIdentityScheme } from '../agent-session-timeline/provider-timeline-identity'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { journalDomainTimelineReads } from './journal-domain-timeline-reads'
import { applyJournalDomainItem } from './journal-domain-item'
import { readJournalStoredItem } from './journal-stored-output-rows'
import { runJournalTransaction } from './database/journal-database'
import { resolveJournalTimelineItem } from './writing/journal-timeline-resolution'

const SHIPPED_RESTORED_WITH_HISTORY =
  "Antigravity couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
// A row a shipped host wrote when it replaced a stale-MCP session under the restored-with-history fact.
const SHIPPED_ROW: AgentJournalItemBody = {
  kind: 'status',
  tone: 'warning',
  ...agentSessionFailureWords(agentSessionFailureFact('sessionRestoredWithHistory'), {
    surface: 'row',
    agentName: 'Antigravity'
  })
}
const FENCE = 1
const identity = createLegacyProviderTimelineIdentityScheme({
  agent: 'antigravity',
  sessionId: 'chat'
}).item({
  namespace: 'provider-session',
  key: { source: 'provider', value: acpSessionNotRestoredItem('lost-key') },
  family: 'item',
  thread: 'provider-session'
})
const itemId = agentJournalItemKey(identity)

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function chatWithShippedRow(epoch: string, hidden: boolean): Database.Database {
  const db = new Database(':memory:')
  databases.push(db)
  migrateJournalDomainSchema(db)
  db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES('chat','workspace',?,10,?)`).run(epoch, FENCE)
  runJournalTransaction(db, () =>
    writeJournalDomainCurrentItem(
      db,
      { sessionId: 'chat', epoch },
      {
        item: { itemId, revision: 1, sequence: 10, observedAt: 1, body: SHIPPED_ROW },
        hidden,
        ownerFence: FENCE
      }
    )
  )
  return db
}

/** A later start re-emits the loss row; this resolves and writes it as the journal's resolved-item
 *  step does (`runJournalSqlSteps`): a dropped resolution writes nothing. */
function reemit(db: Database.Database, epoch: string): 'dropped' | 'written' {
  const [row] = acpSessionNotRestoredRow(
    'lost-key',
    'provider-session',
    'Antigravity',
    'mcp-servers-changed'
  )
  if (row?.type !== 'item.update') {
    throw new Error('expected one loss row')
  }
  const target = { sessionId: 'chat', epoch }
  return runJournalTransaction(db, () => {
    const resolved = resolveJournalTimelineItem(
      journalDomainTimelineReads(db, target, undefined, FENCE),
      { kind: 'acp-loss-warning', identity, body: row.body },
      AGENT_JOURNAL_THREAD_SCOPE,
      0
    )
    if (resolved.kind === 'dropped') {
      return 'dropped'
    }
    applyJournalDomainItem(
      db,
      target,
      {
        kind: 'item',
        identity: resolved.item.identity,
        body: resolved.item.body,
        options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, fence: FENCE }
      },
      2
    )
    return 'written'
  })
}

/** Every stored row for the loss item, decoded, with the flags that decide what readers see. */
function storedRows(db: Database.Database) {
  return db
    .prepare(`SELECT epoch, hidden, payload_json FROM journal_items WHERE session_id='chat'
      AND item_id=? ORDER BY epoch`)
    .all(itemId)
    .map((row) => {
      const item = readJournalStoredItem(db, ['chat', String(row.epoch)], row.payload_json)
      return {
        epoch: row.epoch,
        hidden: row.hidden,
        revision: item.revision,
        kind: item.body.kind === 'status' ? item.body.failure?.kind : undefined
      }
    })
}

describe('a shipped restored-with-history loss row', () => {
  it('is neither rewritten nor duplicated when a later start re-emits its loss', () => {
    expect(SHIPPED_ROW).toMatchObject({ text: SHIPPED_RESTORED_WITH_HISTORY })
    const db = chatWithShippedRow('epoch', false)
    const before = db.prepare(`SELECT * FROM journal_items`).all()
    expect(reemit(db, 'epoch')).toBe('dropped')
    expect(db.prepare(`SELECT * FROM journal_items`).all()).toEqual(before)
    expect(storedRows(db)).toEqual([
      { epoch: 'epoch', hidden: 0, revision: 1, kind: 'sessionRestoredWithHistory' }
    ])
  })

  // The guard sees only visible rows of the current epoch. A hidden row does not stop the write:
  // the same row takes the new kind but stays hidden, so no notice becomes visible.
  it('updates a hidden row in place to the new kind and keeps it hidden', () => {
    const db = chatWithShippedRow('epoch', true)
    expect(reemit(db, 'epoch')).toBe('written')
    expect(storedRows(db)).toEqual([
      { epoch: 'epoch', hidden: 1, revision: 2, kind: 'sessionReplacedForMcpServers' }
    ])
    expect(journalDomainTimelineReadsItem(db, 'epoch')).toBeNull()
  })

  // A later epoch starts with no visible row for the key, so a new visible notice is written there
  // and the earlier epoch's row is left as it was.
  it('writes a new visible notice in a later journal epoch', () => {
    const db = chatWithShippedRow('epoch-1', false)
    db.prepare(`UPDATE journal_chat_state SET epoch='epoch-2' WHERE session_id='chat'`).run()
    expect(reemit(db, 'epoch-2')).toBe('written')
    expect(storedRows(db)).toEqual([
      { epoch: 'epoch-1', hidden: 0, revision: 1, kind: 'sessionRestoredWithHistory' },
      { epoch: 'epoch-2', hidden: 0, revision: 1, kind: 'sessionReplacedForMcpServers' }
    ])
  })
})

/** What a visible-row read of the current epoch finds for the loss item. */
function journalDomainTimelineReadsItem(db: Database.Database, epoch: string) {
  return runJournalTransaction(db, () =>
    journalDomainTimelineReads(db, { sessionId: 'chat', epoch }, undefined, FENCE).item(itemId)
  )
}
