import type Database from '../../sqlite/sync-database'
import type { AgentSessionStoreRowWrites } from './writing/journal-writer-store-row-changes'
import { clearSuccessor } from '../../runtime/agent-session/records/agent-session-sender-identity-revision'
import { isReadableAgentSessionStoreRecord } from '../../runtime/agent-session/records/agent-session-store-row-rules'
import { decodePersistedAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { unmeteredBotBudgetOwners } from './bot-budget-unmetered-admission'
import { settleBotBudgetGoneAdmissions } from './bot-budget-turn-ownership'
import { settleBotBudgetSourceGeneration } from './bot-budget-coverage-observation'
import {
  agentSessionRunPlacement,
  relayedPlacementRootExited
} from '../../../shared/agent-session/lifecycle/agent-session-run-placement'

function decode(sessionId: string, json: string) {
  try {
    const stored: unknown = JSON.parse(json)
    return isReadableAgentSessionStoreRecord(sessionId, stored)
      ? decodePersistedAgentSessionRecord(stored).record
      : null
  } catch {
    return null
  }
}

function lineageStatements(db: Database.Database) {
  return {
    read: db.prepare('SELECT record_json FROM agent_session_records WHERE session_id=?'),
    cached: db.prepare('SELECT signature FROM bot_budget_lineage_records WHERE session_id=?'),
    save: db.prepare(
      'INSERT OR REPLACE INTO bot_budget_lineage_records(session_id,signature) VALUES(?,?)'
    ),
    edge: db.prepare(
      'INSERT OR IGNORE INTO bot_budget_lineage_edges(parent_id,child_id) VALUES(?,?)'
    ),
    source: db.prepare(
      'INSERT OR IGNORE INTO bot_budget_lineage_sources(source_id,session_id) VALUES(?,?)'
    ),
    seed: db.prepare(
      'INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id) VALUES(?,?)'
    )
  }
}

export function recordBotBudgetSessionLineage(
  db: Database.Database,
  rows: AgentSessionStoreRowWrites['records']['upsert']
): void {
  let prepared: ReturnType<typeof lineageStatements> | undefined
  const sql = () => (prepared ??= lineageStatements(db))
  const seen = new Set<string>()
  const pending: [string, string | undefined][] = [...rows]
  for (const [sessionId, json] of pending) {
    if (seen.has(sessionId)) {
      continue
    }
    seen.add(sessionId)
    const saved = json ?? sql().read.get(sessionId)?.record_json
    const record = typeof saved === 'string' ? decode(sessionId, saved) : null
    if (!record) {
      continue
    }
    const fork = record.forkedFrom
    const owner = fork?.botUsageOwner
    const successor = clearSuccessor(record)
    const death = record.lease.deathEvidence
    const placement = agentSessionRunPlacement(record)
    const physicalExit =
      placement?.kind !== 'relayed' ||
      (placement.fence === death?.ownerFence && relayedPlacementRootExited(record, placement))
    const proof =
      physicalExit && death?.kind === 'exit-observed' && death.ownerFence !== undefined
        ? death
        : null
    // An ordinary chat has no lineage to record, so renewing its lease must cost no extra SQL.
    if (!fork && !successor && !proof) {
      continue
    }
    const signature = JSON.stringify([
      fork?.sessionId,
      successor,
      owner?.kind === 'bot' ? owner.botId : null,
      proof?.ownerFence,
      proof?.observedAt
    ])
    if (sql().cached.get(sessionId)?.signature === signature) {
      continue
    }
    sql().save.run(sessionId, signature)
    if (proof && proof.ownerFence !== undefined) {
      settleBotBudgetGoneAdmissions(db, { sessionId }, proof.ownerFence, proof.observedAt)
      settleBotBudgetSourceGeneration(db, sessionId, proof.ownerFence, proof.observedAt)
    }
    if (fork) {
      sql().edge.run(fork.sessionId, sessionId)
      pending.push([fork.sessionId, undefined])
      if (owner?.kind === 'bot') {
        sql().seed.run(owner.botId, sessionId)
      }
      if (owner && owner.kind !== 'none') {
        const sources = [
          ...(owner.unmeteredSources ?? []),
          ...(owner.dispatchId ? [`dispatch:${owner.dispatchId}`] : [])
        ]
        for (const id of sources) {
          sql().source.run(id, sessionId)
          if (id.startsWith('structured-session:')) {
            sql().edge.run(id.slice('structured-session:'.length), sessionId)
          } else if (id.startsWith('bot-owner:')) {
            sql().seed.run(id.slice('bot-owner:'.length), sessionId)
          }
        }
        for (const botId of unmeteredBotBudgetOwners(db, undefined, owner)) {
          sql().seed.run(botId, sessionId)
        }
      }
    }
    if (successor) {
      sql().edge.run(sessionId, successor)
    }
  }
}
