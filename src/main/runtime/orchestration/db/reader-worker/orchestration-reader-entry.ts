// The orchestration reader thread: read-only queries over the orchestration database, off the runtime's
// thread. One request at a time (the client serializes them); each read's snapshot begins when it
// arrives, so it sees every commit main finished before sending it.
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { CLIENT_ENVIRONMENT_PREFIX } from '../../federation/client-asks/client-ask-environment'
import { parentPort } from 'node:worker_threads'
import Database from '../../../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { installWorkerSendLedger } from '../../../../worker-threads/worker-send-ledger'
import {
  readPeerWorkerReportPage,
  readConsumedWorkerReports
} from '../peer-runs/peer-worker-report-queries'
import { readConnectorWorkerCandidates } from '../connector-workers/connector-worker-candidates'
import { readWorkerTerminalListPage } from '../worker-terminal/worker-terminal-list-page-read'
import { readWorkerReportWaitRows } from '../worker-terminal/worker-report-wait-rows-read'
import { listWorkerCreatedWorktrees } from '../worker-dispatch/worker-created-worktrees'
import { queryBotOrchestrationRows } from '../../../../workspaces/cleanup/scan/workspace-cleanup-bot-orchestration-queries'
import { batchReadDispatchWorkerRows } from '../dispatch-context/batch-worker-lineage'
import { listDispatchesCreatedByAny } from '../dispatch-context/dispatches-created-by-any-read'
import {
  readDispatchWorkerListing,
  readWorkerLineageRows
} from '../dispatch-context/dispatch-worker-reads'
import { readWorkerAttentionInputs } from '../worker-terminal/worker-terminal-attention-query'
import {
  batchDispatchReports,
  readPrints
} from '../../../../bots/items/bot-items-linked-worker-print-reads'
import { readServerOwnedWorkerRows } from '../../../../bots/work/bot-work-server-owned-worker-rows'
import { readWorkerDockReasons } from '../../dock/worker-dock-reasons'
import { readInboxReply } from '../messages/inbox-reply-read'
import { readMailboxesHoldingMail } from '../messages/mailboxes-holding-mail'
import {
  readAutomationRunsDailyOutcomes,
  readOrchestrationDailyOutcomes
} from '../telemetry/orchestration-outcomes-daily-read'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type {
  OrchestrationReaderRequest,
  OrchestrationReaderResponse
} from './orchestration-reader-protocol'
import { errorMessage } from '../../../../../shared/errors/error-message'

installWorkerSendLedger('orca-orchestration-reader')

// Main's own lock wait; a longer one is the client's timeout to report.
const BUSY_TIMEOUT_MS = 5000
// Active reader cache (16 MiB) reduces random page faults against checkpoint fsyncs; released on idle by idleShrink.
const ACTIVE_READER_CACHE_SIZE_KIB = -16384

let opened: { path: string; connection: OrchestrationDbConnection } | null = null
const idleShrink = new SqliteIdleShrinkTimer()

function openReadOnly(path: string) {
  return new Database(path, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS })
}

function connectionFor(path: string): OrchestrationDbConnection {
  if (opened?.path !== path) {
    closeOrchestrationReader()
    const db = openReadOnly(path)
    db.pragma(`cache_size = ${ACTIVE_READER_CACHE_SIZE_KIB}`)
    opened = { path, connection: { db } }
  }
  return opened.connection
}

/** Exported for tests, which run it in process behind the same asynchronous boundary. */
export function handleOrchestrationRead(
  request: OrchestrationReaderRequest
): OrchestrationReaderResponse {
  const transient = request.read === 'automationRunsDailyOutcomes'
  let local: Database.Database | null = null
  try {
    if (transient) {
      local = openReadOnly(request.path)
    }
    const connection = local ? { db: local } : connectionFor(request.path)
    // One snapshot per read, so its queries agree; it ends before the answer leaves.
    connection.db.exec('BEGIN')
    try {
      return { id: request.id, ok: true, value: runRead(connection, request) }
    } finally {
      connection.db.exec('COMMIT')
    }
  } catch (error) {
    if (!transient) {
      // A connection left inside a transaction would refuse every later read; the next one reopens it.
      closeOrchestrationReader()
    }
    return { id: request.id, ok: false, error: errorMessage(error) }
  } finally {
    try {
      local?.close()
    } catch {
      // Ignore close errors on transient readonly handles.
    }
  }
}

function runRead(
  connection: OrchestrationDbConnection,
  request: OrchestrationReaderRequest
): unknown {
  switch (request.read) {
    case 'peerWorkerReportPage':
      return readPeerWorkerReportPage(connection, request.args)
    case 'consumedWorkerReports':
      return readConsumedWorkerReports(connection, request.args)
    case 'connectorWorkerCandidates':
      return readConnectorWorkerCandidates(connection, request.args.sessionIds, request.args.now)
    case 'workerTerminalListPage':
      return readWorkerTerminalListPage(connection, request.args)
    case 'workerReportWaitRows':
      return readWorkerReportWaitRows(connection, request.args.runId)
    case 'workerCreatedWorktrees':
      return listWorkerCreatedWorktrees(connection, request.args.worktreeIds)
    case 'botOrchestrationRows':
      return queryBotOrchestrationRows(connection, request.args.worktreeIds)
    case 'dispatchesCreatedByAny':
      return listDispatchesCreatedByAny(connection, request.args.creators, request.args.recentLimit)
    case 'dispatchWorkerListing':
      return readDispatchWorkerListing(connection, request.args)
    case 'dispatchWorkerRows':
      return batchReadDispatchWorkerRows(connection, request.args.dispatchIds, {
        structuredHandlesToFetch: request.args.structuredHandles,
        compactTasks: true
      })
    case 'workerLineageRows':
      return readWorkerLineageRows(connection, request.args.dispatchIds)
    case 'serverOwnedWorkerRows':
      return readServerOwnedWorkerRows(connection, request.args.dispatchIds)
    case 'workerAttentionInputs':
      return readWorkerAttentionInputs(connection, request.args.dispatchIds)
    case 'linkedWorkerPrints':
      return readPrints(connection, request.args.kept)
    case 'linkedWorkerReportsAndReasons':
      return {
        reports: batchDispatchReports(connection, request.args.reportDispatchIds),
        reasons: readWorkerDockReasons(connection, request.args.reasonDispatchIds)
      }
    case 'botChatPendingMail': {
      // Check the whole lineage in one snapshot. A read handoff can belong to a Run
      // the chat coordinates, even when it was not sent to the chat directly.
      const { botId, ids } = request.args
      return Boolean(
        connection.db
          .prepare(
            `WITH targets AS (SELECT value AS id, ?2 || value AS handle FROM json_each(?1))
           SELECT 1 FROM peer_questions_out
           WHERE awaiting = 1 AND asker IN (SELECT handle FROM targets)
           UNION ALL
           SELECT 1 FROM federation_relay_items i
           JOIN peer_mail_conversations c ON c.conversation_id = i.dispatch_id
           WHERE i.direction = 'to_worker' AND i.kind = 'client_ask' AND i.acked_at IS NULL
             AND c.role = 'home' AND c.environment_id LIKE ?3
             AND c.local_party IN (SELECT handle FROM targets)
           UNION ALL
           SELECT 1 FROM open_bot_requests obr
           CROSS JOIN bot_requests r ON r.message_id = obr.message_id
           JOIN messages m ON m.id = r.message_id
           LEFT JOIN bot_request_outcomes o ON o.message_id = r.message_id
           WHERE r.to_bot_id = ?4 AND r.purpose = 'handoff' AND o.message_id IS NULL
             AND (EXISTS (SELECT 1 FROM targets WHERE substr(m.to_handle, -length(id)) = id)
               OR (m.read = 1 AND m.to_handle IN (
                 SELECT 'run:' || h.run_id FROM run_coordinator_handles h
                 JOIN runs t ON t.id = h.run_id
                 JOIN targets s ON h.terminal_handle = s.handle
                 WHERE t.coordinator_orca_session_id IS NULL OR t.coordinator_orca_session_id = s.id
               )))
           LIMIT 1`
          )
          .get(
            JSON.stringify(ids),
            ORCA_SESSION_ADDRESS_PREFIX,
            `${CLIENT_ENVIRONMENT_PREFIX}%`,
            botId
          )
      )
    }
    case 'botItemCommentMail': {
      const row = connection.db
        .prepare('SELECT to_handle, read FROM messages WHERE id = ?')
        .get(request.args.messageId)
      return typeof row?.to_handle === 'string'
        ? { to_handle: row.to_handle, read: Number(row.read) }
        : null
    }
    case 'inboxReply':
      return readInboxReply(connection, request.args)
    case 'mailboxesHoldingMail':
      return readMailboxesHoldingMail(connection, request.args)
    case 'orchestrationDailyOutcomes':
      return readOrchestrationDailyOutcomes(connection, request.args)
    case 'automationRunsDailyOutcomes':
      return readAutomationRunsDailyOutcomes(connection.db, request.args)
  }
}

export function closeOrchestrationReader(): void {
  idleShrink.clear()
  const closing = opened
  opened = null
  try {
    closing?.connection.db.close()
  } catch {
    // A connection that cannot close is dropped all the same; the next read opens a new one.
  }
}

const port = parentPort
if (port) {
  port.on('message', (request: OrchestrationReaderRequest) => {
    idleShrink.clear()
    port.postMessage(handleOrchestrationRead(request))
    idleShrink.schedule(() => opened?.connection.db ?? null)
  })
  port.on('close', closeOrchestrationReader)
}
