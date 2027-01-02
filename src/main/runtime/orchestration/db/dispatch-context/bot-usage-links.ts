import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { readSessionPartyRows } from '../worker-terminal/session-party-rows'

export type UsageDispatch = {
  id: string
  creator: string | null
  assignee: string | null
  turnSession: string | null
  turnItem: string | null
  retryOf: string | null
  followUpOf: string | null
  parent: string | null
  item: string | null
  mail: string | null
  outcome: 'success' | 'failed' | 'cancelled' | 'unknown'
  startedAt: number
  endedAt: number | null
}

export type UsageMail = {
  requestMessageId: string | null
  dispatch: string | null
  senderTurn: string | null
  item: string | null
  reply: boolean
}

const text = (value: unknown) => (typeof value === 'string' && value.length ? value : null)

/** SQLite's own timestamps are UTC without a suffix. */
function instant(value: unknown) {
  const stamp = text(value)
  if (!stamp) {
    return null
  }
  const time = Date.parse(stamp.includes('T') ? stamp : `${stamp.replace(' ', 'T')}Z`)
  return Number.isFinite(time) ? time : null
}

function dispatchOutcome(row: Record<string, unknown>): UsageDispatch['outcome'] {
  if (row.status === 'failed' && row.interrupted === 1) {
    // Abandoning an assignment doesn't prove its worker stopped.
    return row.worker_state === 'stopped' ? 'cancelled' : 'unknown'
  }
  if (row.status === 'failed' || row.status === 'circuit_broken') {
    return 'failed'
  }
  return row.status === 'completed' ? 'success' : 'unknown'
}

// A busy host may have many more attempts than fit in the report. Bound the rowid walk too.
export function readUsageDispatches(connection: OrchestrationDbConnection, limit: number) {
  const dispatches = new Map<string, UsageDispatch>()
  const rows = connection.db.prepare(`WITH recent AS MATERIALIZED (
    SELECT rowid AS position,id,creator_orca_session_id,assignee_orca_session_id,creator_dispatch_id,
      retry_of_dispatch_id,follow_up_of_dispatch_id,origin_ref,handoff_message_id,
      for_message_id,status,created_at,dispatched_at,completed_at,
      last_failure IN ('stopped','abandoned') AS interrupted
    FROM dispatch_contexts ORDER BY rowid DESC LIMIT ?
  ) SELECT d.*,w.state AS worker_state,
    CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options,'$.creatorTurn.sessionId') END AS turn_session,
    CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options,'$.creatorTurn.turnItemId') END AS turn_item,
    CASE WHEN json_valid(w.start_options) THEN coalesce(json_extract(w.start_options,'$.questionInferred'),0) END AS inferred
    FROM recent d LEFT JOIN worker_dispatches w ON w.dispatch_id=d.id
    ORDER BY d.position DESC`)
  let truncated = false
  let scanned = 0
  for (const row of rows.iterate(limit + 1)) {
    if (++scanned > limit) {
      // Creation order says nothing about an older attempt's finish time or retry children.
      truncated = true
      break
    }
    const startedAt = instant(row.dispatched_at) ?? instant(row.created_at)
    const endedAt = instant(row.completed_at)
    if (startedAt === null) {
      continue
    }
    const ref = text(row.origin_ref)
    const id = String(row.id)
    dispatches.set(id, {
      id,
      creator: text(row.creator_orca_session_id),
      assignee: text(row.assignee_orca_session_id),
      turnSession: text(row.turn_session),
      turnItem: text(row.turn_item),
      retryOf: text(row.retry_of_dispatch_id),
      followUpOf: text(row.follow_up_of_dispatch_id),
      parent: text(row.creator_dispatch_id),
      item: ref?.startsWith('bot-item:') ? ref.slice('bot-item:'.length) : null,
      mail: text(row.handoff_message_id) ?? (row.inferred === 0 ? text(row.for_message_id) : null),
      outcome: dispatchOutcome(row),
      startedAt,
      endedAt
    })
  }
  return { dispatches, truncated }
}

/** A dispatch can target an existing bot chat. Only worker-created chats lose their default owner. */
export function readUsageLinks(
  connection: OrchestrationDbConnection,
  { chatIds, messageIds }: { chatIds: readonly string[]; messageIds: readonly string[] }
) {
  const workerChats = new Set<string>()
  for (const row of readSessionPartyRows(connection, chatIds)) {
    if (row.recordedWorker || row.resource) {
      workerChats.add(row.sessionId)
    }
  }
  try {
    return { workerChats, mail: readUsageMail(connection, messageIds) }
  } catch {
    // Missing mail tables in an older database do not invalidate proven worker identities.
    return { workerChats, mail: null }
  }
}

/** Read mail provenance without message text. A worker_done report needs an accepted receipt. */
function readUsageMail(connection: OrchestrationDbConnection, ids: readonly string[]) {
  const mail = new Map<string, UsageMail>()
  if (!ids.length) {
    return mail
  }
  const rows = connection.db
    .prepare(`SELECT m.id, b.message_id AS request_message_id, m.id<>b.message_id AS reply,
      CASE WHEN json_valid(b.send_key) THEN json_extract(b.send_key,'$[0]') END AS sender,
      CASE WHEN json_valid(b.record) THEN json_extract(b.record,'$.item') END AS request_item,
      CASE WHEN m.from_handle=? AND json_valid(m.payload) THEN
        CASE WHEN json_array_length(m.payload,'$.botItems')=1
          THEN json_extract(m.payload,'$.botItems[0].uid') END END AS item,
      CASE WHEN m.type='worker_done' AND d.run_id=m.run_id AND f.facet='worker_report' AND json_valid(f.payload)
        THEN CASE WHEN json_extract(f.payload,'$.status')='accepted' THEN d.id END
        WHEN m.type<>'worker_done' AND b.message_id IS NULL THEN d.id END AS dispatch
    FROM json_each(?) k CROSS JOIN messages m ON m.id=k.value
    LEFT JOIN bot_requests own ON own.message_id=m.id
    LEFT JOIN bot_requests parent ON parent.message_id=m.reply_to AND own.message_id IS NULL
    LEFT JOIN bot_requests b ON b.message_id=coalesce(own.message_id,parent.message_id,m.thread_id)
    LEFT JOIN message_dispatch_provenance p ON p.message_id=m.id
    LEFT JOIN dispatch_contexts d ON d.id=p.dispatch_id AND d.task_id=p.task_id
    LEFT JOIN attempt_observation_facts f ON f.id='worker_report:'||m.id AND f.dispatch_id=d.id AND f.task_id=d.task_id`)
  for (const row of rows.iterate(BOT_ITEM_MAIL_SENDER, JSON.stringify(ids))) {
    mail.set(String(row.id), {
      requestMessageId: text(row.request_message_id),
      dispatch: text(row.dispatch),
      senderTurn: text(row.sender),
      item: text(row.item) ?? text(row.request_item),
      reply: row.reply === 1
    })
  }
  return mail
}
