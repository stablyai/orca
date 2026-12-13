import type { BotWakeUsageRow } from '../../../shared/agent-usage/analytics/bot-wake-usage'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentMessageSource,
  orchestrationMailNotice
} from '../../../shared/agent-session/journal/agent-session-message-source'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readJournalDomainTurnAttribution } from './journal-domain-turn-attribution'
import type { JournalSqlScope } from './journal-sql-scope'

type Wake = Pick<BotWakeUsageRow, 'source' | 'detail'>

export type JournalBotWakeUsage = { rows: BotWakeUsageRow[]; unmeasuredTurns: number }
export type JournalBotWakeUsageRange = {
  from: number
  until: number
  lookAround: boolean
  inheritedThrough?: string
}

function messageWake(item: AgentJournalRenderItem): Wake {
  const { body } = item
  if (body?.kind !== 'message' || body.role !== 'user') {
    return { source: 'unknown', detail: null }
  }
  if (body.origin === 'automation-run' && body.automationRun) {
    const run = body.automationRun
    const source =
      run.trigger === 'scheduled'
        ? 'scheduled'
        : run.trigger === 'event'
          ? 'external'
          : 'manual-automation'
    return { source, detail: run.automation.name }
  }
  if (body.origin === 'connector') {
    return { source: 'external', detail: null }
  }
  const from = readAgentMessageSource(body.from)
  const mail = orchestrationMailNotice(from)
  if ((mail?.messages.length ?? 0) > 1 || (from?.senders.length ?? 0) > 1) {
    return { source: 'combined', detail: null }
  }
  if (body.itemOwner || mail?.itemOwner) {
    return { source: 'item', detail: null }
  }
  const sender = from?.senders[0]
  if (sender) {
    return {
      source: sender.relation === 'worker' ? 'worker-report' : sender.bot ? 'bot-mail' : 'unknown',
      detail: sender.bot ? sender.name : null
    }
  }
  return {
    source: !body.from && !body.origin && !body.command?.idle ? 'message' : 'unknown',
    detail: null
  }
}

function wakeFor(items: AgentJournalRenderItem[], lookAround: boolean): Wake {
  if (items.length > 1) {
    return { source: 'combined', detail: null }
  }
  if (lookAround) {
    return { source: 'look-around', detail: null }
  }
  return items[0] ? messageWake(items[0]) : { source: 'unknown', detail: null }
}

export function mergeBotWakeUsageRow(
  rows: Map<string, BotWakeUsageRow>,
  incoming: BotWakeUsageRow
): void {
  const key = JSON.stringify([incoming.source, incoming.detail])
  const previous = rows.get(key)
  if (!previous) {
    rows.set(key, { ...incoming, usage: { ...incoming.usage } })
    return
  }
  previous.wakes += incoming.wakes
  previous.usage.inputTokens += incoming.usage.inputTokens
  previous.usage.cacheCreationInputTokens += incoming.usage.cacheCreationInputTokens
  previous.usage.cacheReadInputTokens += incoming.usage.cacheReadInputTokens
  previous.usage.outputTokens += incoming.usage.outputTokens
}

export function readJournalBotWakeUsage(
  scope: JournalSqlScope,
  { from, until, lookAround, inheritedThrough }: JournalBotWakeUsageRange
): JournalBotWakeUsage {
  const rows = new Map<string, BotWakeUsageRow>()
  let unmeasuredTurns = 0
  const seen = new Set<string>()
  const turns = scope.db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND kind='turn' AND hidden=0 AND root=1
    AND turn_completed_at>=? AND turn_completed_at<?
    AND (? IS NULL OR ordinal > (
      SELECT ordinal FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?
    ))
    ORDER BY ordinal DESC`)
    .iterate(
      ...scope.prefix,
      from,
      until,
      inheritedThrough ?? null,
      ...scope.prefix,
      inheritedThrough ?? null
    )
  for (const row of turns) {
    const item = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const turn = readAgentJournalTurn(item.body)
    if (!turn || seen.has(turn.turnId)) {
      continue
    }
    seen.add(turn.turnId)
    if (!turn.tokenUsage) {
      unmeasuredTurns++
      continue
    }
    const { messages } = readJournalDomainTurnAttribution(scope, turn.turnId, item.sequence)
    const wake = wakeFor(messages ?? [], lookAround)
    mergeBotWakeUsageRow(rows, { ...wake, wakes: 1, usage: turn.tokenUsage })
  }
  return { rows: [...rows.values()], unmeasuredTurns }
}
