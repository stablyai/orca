// The orchestration reader thread: read-only queries over the orchestration database, off the runtime's
// thread. One request at a time (the client serializes them); each read's snapshot begins when it
// arrives, so it sees every commit main finished before sending it.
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
import { readLocalConnectorWorkerCandidates } from '../dispatch-context/local-connector-worker-read'
import { readUnsettledDispatchChains } from '../dispatch-context/unsettled-dispatch-chains-read'
import { readWorkerAttentionInputs } from '../worker-terminal/worker-terminal-attention-query'
import {
  batchDispatchReports,
  readPrints
} from '../../../../bots/items/bot-items-linked-worker-print-reads'
import { readServerOwnedWorkerRows } from '../../../../bots/work/bot-work-server-owned-worker-rows'
import { readWorkerDockReasons } from '../../dock/worker-dock-reasons'
import { readInboxReply } from '../messages/inbox-reply-read'
import { readRemoteWorkPending, readWorkerHandoffs } from '../bot-requests/worker-handoff-reports'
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
import { errorMessage } from '#shared/errors/error-message'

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
      // Stream large task results into the projection one worker at a time.
      return readDispatchWorkerListing(connection, request.args, (statement, ...args) =>
        statement.iterate(...args)
      )
    case 'localConnectorWorkerCandidates':
      return readLocalConnectorWorkerCandidates(connection, request.args)
    case 'dispatchWorkerRows':
      return batchReadDispatchWorkerRows(connection, request.args.dispatchIds, {
        structuredHandlesToFetch: request.args.structuredHandles,
        compactTasks: true
      })
    case 'workerLineageRows':
      return readWorkerLineageRows(connection, request.args.dispatchIds)
    case 'followUpLineageIds':
      return readFollowUpLineageIds(connection, request.args.dispatchIds)
    case 'unsettledDispatchChains':
      return readUnsettledDispatchChains(connection, request.args.limit)
    case 'serverOwnedWorkerRows':
      return readServerOwnedWorkerRows(connection, request.args.dispatchIds)
    case 'unreadReportDispatches':
      return connection.db
        .prepare(
          `SELECT DISTINCT dispatch_id FROM unread_worker_report_dispatches
             WHERE dispatch_id IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify(request.args.dispatchIds))
        .map((row) => String(row.dispatch_id))
    case 'workerAttentionInputs':
      return readWorkerAttentionInputs(connection, request.args.dispatchIds)
    case 'linkedWorkerPrints':
      return readPrints(connection, request.args.kept)
    case 'linkedWorkerReportsAndReasons':
      return {
        reports: batchDispatchReports(connection, request.args.reportDispatchIds),
        reasons: readWorkerDockReasons(connection, request.args.reasonDispatchIds)
      }
    case 'botItemHandoff': {
      const row = connection.db
        .prepare(
          `SELECT json_extract(r.record, '$.itemCreation.uid') AS uid,
                  json_extract(r.record, '$.itemCreation.requestHash') AS request_hash,
                  r.from_bot_id, m.from_handle, m.to_handle
           FROM bot_requests r LEFT JOIN messages m ON m.id = r.message_id
           WHERE r.send_key = ? AND r.to_bot_id = ? AND r.purpose = 'handoff'`
        )
        .get(request.args.sendKey, request.args.ownerBotId)
      if (!row) {
        return null
      }
      if (
        typeof row.uid !== 'string' ||
        typeof row.request_hash !== 'string' ||
        typeof row.from_bot_id !== 'string' ||
        typeof row.from_handle !== 'string' ||
        typeof row.to_handle !== 'string'
      ) {
        throw new Error('The original item handoff is unavailable.')
      }
      return {
        uid: row.uid,
        requestHash: row.request_hash,
        fromBotId: row.from_bot_id,
        from: row.from_handle,
        to: row.to_handle
      }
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
    case 'workerHandoffs':
      return readWorkerHandoffs(connection, request.args)
    case 'remoteWorkPending':
      return readRemoteWorkPending(connection, request.args)
    case 'mailboxesHoldingMail':
      return readMailboxesHoldingMail(connection, request.args)
    case 'orchestrationDailyOutcomes':
      return readOrchestrationDailyOutcomes(connection, request.args)
    case 'automationRunsDailyOutcomes':
      return readAutomationRunsDailyOutcomes(connection.db, request.args)
  }
}

const FOLLOW_UP_ANCESTORS_SQL = `WITH RECURSIVE chain(id) AS (
  SELECT value FROM json_each(?)
  UNION
  SELECT d.follow_up_of_dispatch_id
    FROM dispatch_contexts d
    JOIN chain c ON d.id = c.id
   WHERE d.follow_up_of_dispatch_id IS NOT NULL
)
SELECT id FROM chain`

const LINEAGE_RESOURCE_IDS_SQL = `SELECT id
  FROM worker_terminal_resources
 WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))
UNION
SELECT resource_id AS id
  FROM worker_terminal_resource_prior_owners
 WHERE dispatch_id IN (SELECT value FROM json_each(?))`

const RESOURCE_DISPATCH_IDS_SQL = `SELECT origin_dispatch_id AS id
  FROM worker_terminal_resources
 WHERE id IN (SELECT value FROM json_each(?))
UNION
SELECT owner_dispatch_id AS id
  FROM worker_terminal_resources
 WHERE id IN (SELECT value FROM json_each(?))
UNION
SELECT dispatch_id AS id
  FROM worker_terminal_resource_prior_owners
 WHERE resource_id IN (SELECT value FROM json_each(?))`

/** Exported for in-memory tests; production runs this on the orchestration reader thread. */
export function readFollowUpLineageIds(
  connection: OrchestrationDbConnection,
  dispatchIds: readonly string[]
): string[] {
  const seenDispatches = new Set<string>()
  const seenResources = new Set<string>()
  const collectUnseen = (rows: readonly { id?: unknown }[], seen: Set<string>): string[] => {
    const fresh: string[] = []
    for (const row of rows) {
      if (typeof row.id === 'string' && row.id && !seen.has(row.id)) {
        seen.add(row.id)
        fresh.push(row.id)
      }
    }
    return fresh
  }
  let frontier = [...new Set(dispatchIds.filter(Boolean))]
  while (frontier.length > 0) {
    const newlyDiscovered = collectUnseen(
      connection.db.prepare(FOLLOW_UP_ANCESTORS_SQL).all(JSON.stringify(frontier)),
      seenDispatches
    )
    if (newlyDiscovered.length === 0) {
      break
    }
    const dispatchJson = JSON.stringify(newlyDiscovered)
    const newResources = collectUnseen(
      connection.db.prepare(LINEAGE_RESOURCE_IDS_SQL).all(dispatchJson, dispatchJson),
      seenResources
    )
    if (newResources.length === 0) {
      break
    }
    const resourceJson = JSON.stringify(newResources)
    const resourceDispatches = connection.db
      .prepare(RESOURCE_DISPATCH_IDS_SQL)
      .all(resourceJson, resourceJson, resourceJson)
    frontier = []
    for (const row of resourceDispatches) {
      if (typeof row.id === 'string' && row.id && !seenDispatches.has(row.id)) {
        frontier.push(row.id)
      }
    }
  }
  return [...seenDispatches]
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
