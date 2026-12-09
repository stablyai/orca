import type Database from '../../sqlite/sync-database'
import type { AgentJournalBotUsageOwner } from '../../../shared/agent-session/journal/agent-journal-bot-usage-owner'
import { readBotBudgetStatus, recordBotBudgetUnavailable } from './bot-budget-policy'

export function unmeteredBotBudgetOwners(
  db: Database.Database,
  sessionId: string | undefined,
  owner: AgentJournalBotUsageOwner | null | undefined
) {
  const dispatchId =
    owner?.kind === 'unknown' && owner.reason === 'worker' ? owner.dispatchId : null
  const sources = new Set(owner && owner.kind !== 'none' ? owner.unmeteredSources : [])
  if (sessionId) {
    sources.add(`structured-session:${sessionId}`)
  }
  if (dispatchId) {
    sources.add(`dispatch:${dispatchId}`)
  }
  if (sources.size === 0) {
    return []
  }
  const prefix = 'structured-session:'
  const sessions = [...sources]
    .filter((source) => source.startsWith(prefix))
    .map((source) => source.slice(prefix.length))
  const suffixes = (prefix: string) =>
    [...sources]
      .filter((source) => source.startsWith(prefix))
      .map((source) => source.slice(prefix.length))
  const knownBot = owner?.kind === 'bot' ? owner.botId : ''
  const owners = db
    .prepare(`SELECT bot_id FROM bot_budget_unavailable WHERE source_id IN (SELECT value FROM json_each(?)) AND bot_id<>?
    UNION SELECT bot_id FROM bot_budget_session_owners WHERE session_id IN (SELECT value FROM json_each(?)) AND bot_id<>?
    UNION SELECT bot_id FROM bot_budget_checkpoints WHERE provider='claude' AND source_id IN (SELECT value FROM json_each(?)) AND bot_id<>?
    UNION SELECT bot_id FROM bot_budget_sources WHERE provider='codex' AND source_id IN (SELECT value FROM json_each(?)) AND bot_id<>?
    UNION SELECT value AS bot_id FROM json_each(?) WHERE value<>?`)
    .all(
      JSON.stringify([...sources]),
      knownBot,
      JSON.stringify(sessions),
      knownBot,
      JSON.stringify([...sources]),
      knownBot,
      JSON.stringify(suffixes('codex:')),
      knownBot,
      JSON.stringify(suffixes('bot-owner:')),
      knownBot
    )
  return owners.map((row) => String(row.bot_id))
}

export function unmeteredBotBudgetStatus(
  db: Database.Database,
  sessionId: string | undefined,
  owner: AgentJournalBotUsageOwner | null | undefined,
  now: number
) {
  for (const botId of unmeteredBotBudgetOwners(db, sessionId, owner)) {
    const status = readBotBudgetStatus(db, botId, now)
    if (status.reason !== 'disabled') {
      return { ...status, reason: 'accounting_unavailable' as const }
    }
  }
  return null
}

export function recordUnmeteredBotBudgetSubmission(
  db: Database.Database,
  sessionId: string,
  owner: AgentJournalBotUsageOwner | null | undefined,
  now: number,
  fence?: number
): void {
  for (const botId of unmeteredBotBudgetOwners(db, sessionId, owner)) {
    if (fence === undefined) {
      db.prepare(
        'INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id) VALUES(?,?)'
      ).run(botId, sessionId)
      continue
    }
    recordBotBudgetUnavailable(db, {
      botId,
      sourceId: `structured-session:${sessionId}`,
      now,
      active: true,
      incarnation: String(fence)
    })
  }
}
