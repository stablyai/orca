import type Database from '../../sqlite/sync-database'
import type { AgentSessionStoreRowWrites } from './journal-writer-store-row-changes'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { clearSuccessor } from '../../runtime/agent-session/records/agent-session-sender-identity-revision'
import { unmeteredBotBudgetOwners } from './bot-budget-unmetered-admission'
import type { AgentJournalBotUsageOwner } from '../../../shared/agent-session/journal/agent-journal-bot-usage-owner'

export function recordBotBudgetSessionLineage(
  db: Database.Database,
  rows: AgentSessionStoreRowWrites['records']['upsert']
): void {
  const read = db.prepare('SELECT record_json FROM agent_session_records WHERE session_id=?')
  const inherit = db.prepare(`INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id)
    SELECT bot_id,? FROM bot_budget_session_owners WHERE session_id=?`)
  const seed = db.prepare(
    'INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id) VALUES(?,?)'
  )
  const seen = new Set<string>()
  const edges: [string, string][] = []
  const snapshots: [string, AgentJournalBotUsageOwner][] = []
  const pending: [string, string | undefined][] = [...rows]
  for (const [sessionId, json] of pending) {
    if (seen.has(sessionId)) {
      continue
    }
    seen.add(sessionId)
    const saved = json ?? read.get(sessionId)?.record_json
    if (typeof saved !== 'string') {
      continue
    }
    const record: Pick<AgentSessionRecord, 'forkedFrom' | 'conversationCommand'> = JSON.parse(saved)
    const fork = record.forkedFrom
    if (fork) {
      pending.push([fork.sessionId, undefined])
      edges.push([sessionId, fork.sessionId])
      const owner = fork.botUsageOwner
      if (owner?.kind === 'bot') {
        seed.run(owner.botId, sessionId)
      }
      if (owner && owner.kind !== 'none') {
        snapshots.push([sessionId, owner])
      }
    }
    const successor = clearSuccessor(record)
    if (successor) {
      edges.push([successor, sessionId])
    }
  }
  let changed: boolean
  do {
    changed = false
    for (const [child, parent] of edges) {
      changed = inherit.run(child, parent).changes > 0 || changed
    }
    for (const [child, owner] of snapshots) {
      for (const botId of unmeteredBotBudgetOwners(db, undefined, owner)) {
        changed = seed.run(botId, child).changes > 0 || changed
      }
    }
  } while (changed)
}
