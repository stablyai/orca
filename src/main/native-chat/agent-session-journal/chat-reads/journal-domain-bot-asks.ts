import type {
  AgentJournalQuestionItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalBotAsk } from '../../../../shared/bots/needs-you/bot-ask-row'
import type { JournalSqlScope } from './journal-sql-scope'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

const PAGE = 64
const QUESTION_MAX_CHARS = 200

type Question = AgentJournalRenderItem & { body: AgentJournalQuestionItem }

/** Codex journals a request as one row per question (`codex-prompt:<thread>:<promptKey>:<q>`). An
 *  MCP form is one row whose key (`mcp-elicitation:<fence>:<request>`) has colons of its own. */
function askKey(itemId: string): string {
  const identity = parseAgentJournalItemKey(itemId)
  const parts = identity?.provider === 'orca' ? identity.clientMessageId.split(':') : []
  return parts[0] === 'codex-prompt' && parts[2] !== 'mcp-elicitation'
    ? parts.slice(0, 3).join(':')
    : itemId
}

/** `answered-delivered` once each answer carries the handoff mark; plain `answered` is unknown, as on
 *  rows from before the mark. A failed handoff leaves `<item>#delivery`, and a Codex answer held
 *  for its request's other questions is never sent once one of them is cancelled. */
function askState(rows: readonly Question[], undelivered: (itemId: string) => boolean): string {
  const resolutions = rows.map((row) => row.body.resolution)
  if (resolutions.some((resolution) => resolution.state === 'pending')) {
    return 'pending'
  }
  const cancelled = resolutions.find((resolution) => resolution.state === 'cancelled')
  const answered = rows.filter((row) => row.body.resolution.state === 'resolved')
  if (answered.length === 0) {
    return cancelled?.cancelCause ? `cancelled:${cancelled.cancelCause}` : resolutions[0].state
  }
  if (cancelled || answered.some((row) => undelivered(row.itemId))) {
    return 'answered-not-delivered'
  }
  return answered.every((row) => row.body.resolution.delivered) ? 'answered-delivered' : 'answered'
}

/** The epoch's newest `limit` asks, newest first. */
export function readJournalDomainBotAsks(scope: JournalSqlScope, limit: number): JournalBotAsk[] {
  // The kind index reaches question rows only, so a chat's other rows are never read. An ordinal
  // is fixed when a row is first written, so it orders asks by when they were raised.
  const page = scope.db.prepare(`SELECT ordinal,payload_json
    FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='question' AND ordinal<?
    ORDER BY ordinal DESC LIMIT ${PAGE}`)
  const marker = scope.db.prepare(
    'SELECT 1 FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0'
  )
  const asks = new Map<string, Question[]>()
  let position = Number.MAX_SAFE_INTEGER
  read: for (;;) {
    const rows = page.all(...scope.prefix, position)
    for (const row of rows) {
      const read = scope.examined(row)
      position = Number(read.ordinal)
      const item = scope.decode<Question>(read.payload_json)
      const key = askKey(item.itemId)
      const ask = asks.get(key)
      if (ask) {
        ask.push(item)
      } else if (asks.size === limit) {
        break read
      } else {
        asks.set(key, [item])
      }
    }
    if (rows.length < PAGE) {
      break
    }
  }
  const undelivered = (itemId: string) =>
    marker.get(
      ...scope.prefix,
      agentJournalItemKey({ provider: 'orca', clientMessageId: `${itemId}#delivery` })
    ) !== undefined
  return [...asks.values()].map((rows) => ({
    // Rows come newest first; the ask reads as its first question.
    question: sliceAtCodeUnitLimit(rows.at(-1)?.body.question ?? '', QUESTION_MAX_CHARS),
    state: askState(rows, undelivered),
    at: Math.max(...rows.map((row) => row.observedAt))
  }))
}
