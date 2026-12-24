import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { readCreatedWorktreeEffect } from '../../terminal-authority/release/terminal-less-worker-release'
import { formerlyOwnedResourceIdSql } from '../worker-terminal/worker-terminal-prior-owner-index'
import { WORKER_DISPATCH_WORKTREE_EXPR } from '../worker-dispatch/worker-created-worktrees'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { exposeMessageTimestamps } from '../utc-timestamp'

// One page is copied onto the runtime's thread at once and must fit the reader's capped heap.
const PAGE_MAX_ROWS = 500
const PAGE_MAX_CHARS = 1024 * 1024

// A reused worktree has no creation effect. On the worker server only the
// terminal resource records the host, even after custody moves to a successor.
const RESOURCE_FOR_DISPATCH = `COALESCE(
  (SELECT id FROM worker_terminal_resources WHERE owner_dispatch_id = recorded.id),
  ${formerlyOwnedResourceIdSql('recorded.id')},
  (SELECT id FROM worker_terminal_resources WHERE origin_dispatch_id = recorded.id
    ORDER BY updated_at DESC LIMIT 1)
)`

// A federated worker belongs to the paired environment on its home server
// and to its attachment on the worker server.
const WORKTREE_PARTIES = `WITH target(id, host, environment) AS (VALUES (?, ?, ?)),
recorded(id, handle, scope, effects) AS (
  SELECT w.dispatch_id, w.agent_terminal_handle, d.host_scope, w.effects FROM target
  CROSS JOIN worker_dispatches w ON (${WORKER_DISPATCH_WORKTREE_EXPR}) = target.id
  LEFT JOIN dispatch_contexts d ON d.id = w.dispatch_id
  WHERE NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = w.dispatch_id)
  UNION ALL
  SELECT a.dispatch_id, a.terminal_handle, NULL, a.effects FROM target
  JOIN remote_dispatch_attachments a ON a.worktree_id = target.id
), dispatches(id, handle) AS (
  SELECT recorded.id, recorded.handle FROM target CROSS JOIN recorded
  WHERE inbox_worktree_host(COALESCE(recorded.scope, (SELECT host_scope
    FROM worker_terminal_resources WHERE id = ${RESOURCE_FOR_DISPATCH})),
    recorded.effects, target.id) = target.host
  UNION ALL
  SELECT f.dispatch_id, f.remote_terminal_handle FROM target
  JOIN federated_dispatches f ON f.remote_worktree_id = target.id AND f.environment_id = target.environment
), parties(address) AS (
  SELECT 'dispatch:' || id FROM dispatches
  UNION SELECT handle FROM dispatches WHERE handle IS NOT NULL
  UNION SELECT t.terminal_handle FROM target
    JOIN worker_terminal_resources t ON t.worktree_id = target.id
    WHERE inbox_worktree_host(t.host_scope, NULL, NULL) = target.host
  UNION SELECT value FROM json_each(?)
)`

const registered = new WeakSet<OrchestrationDbConnection['db']>()

// Use the same recorded scope as worktree ownership. Only absent legacy scopes
// default to local. An unreadable scope cannot prove that a host owns the row.
function inboxWorktreeHost(scope: unknown, effects: unknown, id: unknown): ExecutionHostId | null {
  const created =
    typeof effects === 'string' && typeof id === 'string'
      ? readCreatedWorktreeEffect(effects, id)
      : null
  const host = readWorkerTerminalHostScope(
    created?.hostScope ?? (typeof scope === 'string' ? scope : null)
  )
  if (host.kind === 'local' || host.kind === 'absent') {
    return LOCAL_EXECUTION_HOST_ID
  }
  return host.kind === 'remote' && host.scope?.kind === 'ssh'
    ? toSshExecutionHostId(host.scope.targetId)
    : null
}

export type InboxReplyArgs = {
  mailbox?: string
  worktree?: { id: string; hostId: ExecutionHostId; terminalHandles: readonly string[] }
  runId?: string
  /** SQLite's LIMIT: a negative one is no limit. */
  limit: number
  /** Only mail older than this sequence. */
  beforeSequence?: number
}

export type InboxReplyMessage = Omit<MessageRow, 'answer_sender_snapshot' | 'reply_to'>

export type InboxReplyPage = { messages: InboxReplyMessage[]; more: boolean }

/** Newest mail first, read or not, without marking it read. A page is never empty while mail remains. */
export function readInboxReply(
  connection: OrchestrationDbConnection,
  { mailbox, runId, worktree, limit, beforeSequence }: InboxReplyArgs
): InboxReplyPage {
  // Why: an `(? IS NULL OR run_id = ?)` predicate hides the sequence indexes and scans the table.
  const filters: string[] = []
  const filterArgs: (string | number | null)[] = []
  if (worktree) {
    filters.push(
      '(from_handle IN (SELECT address FROM parties) OR to_handle IN (SELECT address FROM parties))'
    )
    if (!registered.has(connection.db)) {
      connection.db.function('inbox_worktree_host', inboxWorktreeHost)
      registered.add(connection.db)
    }
    const host = parseExecutionHostId(worktree.hostId)
    filterArgs.push(
      worktree.id,
      worktree.hostId,
      host?.kind === 'runtime' ? host.environmentId : null,
      JSON.stringify(worktree.terminalHandles)
    )
  }
  if (runId !== undefined) {
    filters.push('run_id = ?')
    filterArgs.push(runId)
  }
  if (mailbox !== undefined) {
    filters.push('to_handle = ?')
    filterArgs.push(mailbox)
  }
  if (beforeSequence !== undefined) {
    filters.push('sequence < ?')
    filterArgs.push(beforeSequence)
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow.
  const rows = connection.db
    .prepare(
      `${worktree ? WORKTREE_PARTIES : ''} SELECT ${MESSAGE_COLUMN_LIST} FROM messages ${where} ORDER BY sequence DESC LIMIT ?`
    )
    .iterate(...filterArgs, limit) as Iterable<MessageRow>
  const messages: InboxReplyMessage[] = []
  let chars = 0
  for (const row of rows) {
    const {
      answer_sender_snapshot: _answer,
      reply_to: _replyTo,
      ...message
    } = exposeMessageTimestamps(row)
    chars += textLength(message)
    if (messages.length === PAGE_MAX_ROWS || (messages.length > 0 && chars > PAGE_MAX_CHARS)) {
      return { messages, more: true }
    }
    messages.push(message)
  }
  return { messages, more: false }
}

function textLength(message: InboxReplyMessage): number {
  let length = 0
  for (const value of Object.values(message)) {
    length += typeof value === 'string' ? value.length : 0
  }
  return length
}
