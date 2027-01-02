import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { readJournalDomainAcceptedSendOfRow } from './journal-domain-send-and-prompt-reads'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { BotUsageTurn, BotUsageOutcome } from '#shared/agent-usage/analytics/bot-request-usage'
import type { JournalSqlScope } from './journal-sql-scope'
import { readJournalDomainTurnAttribution } from './journal-domain-turn-attribution'

export type UsageTurnQuery = {
  since: number
  limit: number
  claudeKeys: string[]
}

export type JournalUsageTurn = {
  id: string
  providerTurnId: string
  threadId: string | null
  claudeKeys: string[]
  opener: string | null
  parent: string | null
  automationId: string | null
  runId: string | null
  answeredRuns: string[]
  dispatchId: string | null
  mailIds: string[]
  mixed: boolean
  direct: 'manual' | 'connector' | null
  startedAt: number
  endedAt: number | null
  trigger: BotUsageTurn['trigger']
  durationMs: number | null
  approvalMs: number | null
  queueMs: number | null
  outcome: BotUsageOutcome
}

export type JournalUsageTurns = { turns: JournalUsageTurn[]; truncated: boolean }

/** Resolve Claude's assistant identities using the same aliases as the history importer. */
function claudeTurnKeys(scope: JournalSqlScope, keys: string[]) {
  const matches = new Map<string, string[]>()
  if (keys.length === 0) {
    return matches
  }
  // An assistant message can start at any block. Keep it only when every block agrees on the turn.
  const owner = scope.db.prepare(`SELECT DISTINCT i.turn_item_id AS turn FROM (
    SELECT item_id AS key,item_id FROM journal_items
      WHERE session_id=?1 AND epoch=?2 AND item_id BETWEEN ?3 AND ?4
    UNION ALL SELECT provider_item_id AS key,item_id FROM journal_item_aliases
      WHERE session_id=?1 AND epoch=?2 AND provider_item_id BETWEEN ?3 AND ?4
  ) k JOIN journal_items i ON i.session_id=?1 AND i.epoch=?2 AND i.item_id=k.item_id
    WHERE (?3=?4 OR substr(k.key,length(?3)) NOT GLOB '*[^0-9]*')
      AND i.hidden=0 AND i.root=1 AND i.turn_item_id IS NOT NULL LIMIT 2`)
  for (const key of new Set(keys)) {
    const identity = parseAgentJournalItemKey(key)
    const block =
      identity?.provider === 'claude' &&
      identity.uuid.startsWith('block:') &&
      identity.uuid.endsWith(':0')
    const rows = owner.all(...scope.prefix, key, block ? `${key.slice(0, -1)}:` : key)
    if (rows.length !== 1) {
      continue
    }
    const turn = String(scope.examined(rows[0]!).turn)
    const list = matches.get(turn) ?? []
    list.push(key)
    matches.set(turn, list)
  }
  return matches
}

function directOrigin(body: AgentJournalMessageItem | null): JournalUsageTurn['direct'] {
  if (
    body?.role !== 'user' ||
    body.from ||
    body.connectorClaim ||
    body.carriedCards?.length ||
    body.carriedAskers?.length
  ) {
    return null
  }
  if (body.origin === 'connector') {
    // One opener can hold several requests. A continuation can also have the connector origin.
    const delivery = body.connectorDelivery
    return delivery && !delivery.carried?.length ? 'connector' : null
  }
  return !body.origin ? 'manual' : null
}

function readTurnSource(
  scope: JournalSqlScope,
  item: AgentJournalRenderItem,
  turn: AgentJournalTurnLifecycle
) {
  const { opener, messages, turnItemId } = readJournalDomainTurnAttribution(
    scope,
    turn.turnId,
    Number.MAX_SAFE_INTEGER
  )
  const body = opener?.body.kind === 'message' ? opener.body : null
  const source = body?.from?.orchestration
  const accepted = opener ? readJournalDomainAcceptedSendOfRow(scope, opener.itemId) : null
  const providerTurnId = turn.providerTurnId ?? turn.turnId
  const providerKeys = [turn.userItemId, accepted?.providerItemId].flatMap((key) => {
    const identity = key && parseAgentJournalItemKey(key)
    return identity && identity.provider === 'codex' && identity.turnId === providerTurnId
      ? [identity.threadId]
      : []
  })
  const answeredRuns = (messages ?? []).flatMap((message) =>
    message.body.kind === 'message' && message.body.automationRun?.runId
      ? [message.body.automationRun.runId]
      : []
  )
  const mailIds = source?.message === 'mail-notice' ? source.messages.map((m) => m.messageId) : []
  const origins = [
    ...new Set(
      [
        ...(turn.answeredTurnItemIds ?? [turn.originTurnItemId]),
        accepted?.continuesTurnItemId
      ].filter(Boolean)
    )
  ]
  const mixed = turnItemId !== item.itemId || (messages?.length ?? 0) > 1 || origins.length > 1
  return {
    id: item.itemId,
    providerTurnId,
    threadId: new Set(providerKeys).size === 1 ? providerKeys[0]! : null,
    answeredRuns,
    opener: opener?.itemId ?? null,
    parent: origins[0] && origins[0] !== item.itemId ? origins[0] : null,
    automationId: body?.automationRun?.automation.id ?? null,
    trigger: body?.automationRun?.trigger ?? null,
    runId: body?.automationRun?.runId ?? null,
    dispatchId: source?.dispatchId ?? null,
    mailIds,
    mixed,
    direct: directOrigin(body)
  }
}

/** Project only receipts and execution metadata on the journal reader. No message bodies leave it. */
export function readJournalUsageTurns(
  scope: JournalSqlScope,
  query: UsageTurnQuery
): JournalUsageTurns {
  const turns: JournalUsageTurn[] = []
  const keys = claudeTurnKeys(scope, query.claudeKeys)
  const rows = scope.db
    .prepare(`SELECT payload_json FROM journal_items INDEXED BY journal_items_turn_marker
    WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1 AND context_clear=0 AND root=1
      AND (turn_completed_at IS NULL OR turn_completed_at >= ?)
    ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?`)
  // Older markers can lack a completion time. Bound their payload reads separately.
  const maxSkipped = 32
  let skipped = 0
  let truncated = false
  for (const row of rows.iterate(...scope.prefix, query.since, query.limit + maxSkipped + 1)) {
    if (skipped === maxSkipped) {
      truncated = true
      break
    }
    const item = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const turn = readAgentJournalTurn(item.body)
    if (
      !turn ||
      (turn.completedAt ?? (turn.state === 'running' ? Infinity : item.observedAt)) < query.since
    ) {
      skipped++
      continue
    }
    if (turns.length === query.limit) {
      truncated = true
      break
    }
    const outcome = readAgentJournalTurnOutcome(turn)
    turns.push({
      ...readTurnSource(scope, item, turn),
      claudeKeys: keys.get(item.itemId) ?? [],
      startedAt: turn.startedAt ?? item.observedAt,
      endedAt: turn.completedAt ?? null,
      durationMs: turn.durationMs ?? null,
      approvalMs: null,
      queueMs:
        turn.requestedAt !== undefined && turn.startedAt !== undefined
          ? Math.max(0, turn.startedAt - turn.requestedAt)
          : null,
      outcome:
        turn.state === 'running'
          ? 'running'
          : outcome === 'success'
            ? 'success'
            : outcome === 'failure'
              ? 'failed'
              : outcome === 'cancellation'
                ? 'cancelled'
                : 'unknown'
    })
  }
  if (turns.length) {
    addApprovalTimes(scope, turns, query.limit)
  }
  return { turns, truncated }
}

/** Count overlapping approval cards once. An unresolved interval cannot establish a duration. */
function addApprovalTimes(scope: JournalSqlScope, turns: JournalUsageTurn[], limit: number) {
  const wanted = new Map(turns.map((turn) => [turn.id, turn]))
  const intervals = new Map<string, [number, number][] | null>()
  const rows = scope.db
    .prepare(`SELECT turn_item_id,payload_json FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='approval' AND root=1
    ORDER BY ordinal DESC LIMIT ?`)
  let count = 0
  for (const row of rows.iterate(...scope.prefix, limit + 1)) {
    if (count++ === limit) {
      return
    }
    const turn = wanted.get(String(scope.examined(row).turn_item_id))
    if (!turn || !turn.endedAt || intervals.get(turn.id) === null) {
      continue
    }
    const item = scope.decode<AgentJournalRenderItem>(row.payload_json)
    const resolution = item.body.kind === 'approval' ? item.body.resolution : null
    const end = resolution?.resolvedAt
    if (
      !end ||
      resolution.state !== 'resolved' ||
      item.recovered ||
      item.observedAt < turn.startedAt ||
      end < item.observedAt ||
      end > turn.endedAt
    ) {
      intervals.set(turn.id, null)
      continue
    }
    const parts = intervals.get(turn.id) ?? []
    parts.push([item.observedAt, end])
    intervals.set(turn.id, parts)
  }
  for (const turn of turns) {
    const parts = intervals.get(turn.id)
    if (parts) {
      let last = turn.startedAt
      let total = 0
      for (const [start, end] of parts.sort((a, b) => a[0] - b[0])) {
        total += Math.max(0, end - Math.max(start, last))
        last = Math.max(last, end)
      }
      turn.approvalMs = total
    }
  }
}
