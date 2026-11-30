import type Database from '../../sqlite/sync-database'
import type { JournalStopSettleFact } from './journal-writer-host-facts'
import type {
  JournalDomainControlCommit,
  JournalDomainControlOperation
} from './journal-domain-control-command'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { applyJournalDomainItem } from './journal-domain-item'
import { readJournalStoredItem } from './journal-stored-output-rows'

type Target = { sessionId: string; epoch: string }

/** Quit explains only a presented interrupted turn; an existing cut writes nothing. */
export function appendShutdownCut(
  db: Database.Database,
  target: Target,
  input: Extract<JournalDomainControlOperation, { kind: 'shutdown-cut' }>['input'],
  facts: { stopSettle?: JournalStopSettleFact },
  savedAt: number,
  result: JournalDomainControlCommit
): JournalDomainControlCommit {
  const itemId = agentJournalItemKey(input.identity)
  const turn = readAgentJournalTurn(visibleItem(db, target, input.turnItemId)?.body)
  if (
    visibleItem(db, target, itemId) ||
    !turn ||
    agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) }) !==
      'interruption'
  ) {
    return result
  }
  const written = applyJournalDomainItem(
    db,
    target,
    {
      kind: 'item',
      identity: input.identity,
      body: input.body,
      options: { fence: input.fence, turnScope: { kind: 'turn', turnItemId: input.turnItemId } }
    },
    savedAt,
    facts.stopSettle
  )
  const { outcome: _outcome, publicCursor: _public, ...publication } = written
  Object.assign(result, publication)
  const item = written.items.find((entry) => entry.itemId === itemId) ?? written.items[0]!
  result.coordinates.push({ kind: 'item', epoch: target.epoch, seq: written.cursor.sequence })
  result.value = { cursor: written.cursor, itemId, revision: item.revision }
  return result
}

function visibleItem(
  db: Database.Database,
  target: Target,
  key: string
): AgentJournalRenderItem | null {
  const row = db
    .prepare(`SELECT payload_json FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=COALESCE((SELECT item_id FROM journal_item_aliases
      WHERE session_id=? AND epoch=? AND provider_item_id=?),?)`)
    .get(target.sessionId, target.epoch, target.sessionId, target.epoch, key, key)
  return row ? readJournalStoredItem(db, [target.sessionId, target.epoch], row.payload_json) : null
}
