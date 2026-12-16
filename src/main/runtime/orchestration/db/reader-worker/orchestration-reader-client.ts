// Read-only orchestration queries on their own thread: a contended or slow database waits there, not on
// the runtime's loop. Started on first use, released when idle. A database with no file (tests) reads
// in place; a failed, timed-out or crashed read fails its caller and never moves onto the runtime's thread.
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../../../worker-threads/worker-thread-request-queue'
import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../../../worker-threads/worker-thread-transport'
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
import {
  readBotTurnLastEndedAt,
  readBotTurnPromptCache,
  readBotTurnPromptCacheByProvider
} from '../bot-turn-usage/bot-turn-usage-store'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type {
  OrchestrationReadName,
  OrchestrationReaderRequest,
  OrchestrationReaderResponse,
  OrchestrationReads
} from './orchestration-reader-protocol'

const WORKER_ENTRY_FILENAME = 'orchestration-reader-entry.js'
// A read's budget from dispatch: a cold open plus main's own 5 s lock wait.
const READ_TIMEOUT_MS = 10_000
// Outlives the connector's 10 s poll, so a polling runtime keeps one warm thread.
const IDLE_TEARDOWN_MS = 60_000
const MAX_QUEUED_READS = 100

function spawnOrchestrationReader(): WorkerRequestTransport {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-orchestration-reader' }
  )
}

const IN_PLACE: {
  [K in OrchestrationReadName]: (
    connection: OrchestrationDbConnection,
    args: OrchestrationReads[K]['args']
  ) => OrchestrationReads[K]['value']
} = {
  peerWorkerReportPage: readPeerWorkerReportPage,
  consumedWorkerReports: readConsumedWorkerReports,
  workerDispatchesAwaitingUsage: () => {
    throw new Error('workerDispatchesAwaitingUsage needs an orchestration database file')
  },
  workerDispatchUsage: () => {
    throw new Error('workerDispatchUsage needs an orchestration database file')
  },
  remoteAttachmentSharesTerminal: () => {
    throw new Error('remoteAttachmentSharesTerminal needs an orchestration database file')
  },
  botTurnLastEndedAt: (connection, args) => readBotTurnLastEndedAt(connection, args),
  botTurnPromptCache: (connection, args) => readBotTurnPromptCache(connection, args),
  botTurnPromptCacheByProvider: (connection, args) =>
    readBotTurnPromptCacheByProvider(connection, args),
  connectorWorkerCandidates: (connection, args) =>
    readConnectorWorkerCandidates(connection, args.sessionIds, args.now),
  workerTerminalListPage: (connection, args) => readWorkerTerminalListPage(connection, args),
  workerReportWaitRows: (connection, args) => readWorkerReportWaitRows(connection, args.runId),
  workerCreatedWorktrees: (connection, args) =>
    listWorkerCreatedWorktrees(connection, args.worktreeIds),
  botOrchestrationRows: (connection, args) =>
    queryBotOrchestrationRows(connection, args.worktreeIds),
  dispatchesCreatedByAny: (connection, args) =>
    listDispatchesCreatedByAny(connection, args.creators, args.recentLimit),
  dispatchWorkerListing: (connection, args) => readDispatchWorkerListing(connection, args),
  dispatchWorkerRows: (connection, args) =>
    batchReadDispatchWorkerRows(connection, args.dispatchIds, {
      structuredHandlesToFetch: args.structuredHandles,
      compactTasks: true
    }),
  workerLineageRows: (connection, args) => readWorkerLineageRows(connection, args.dispatchIds),
  followUpLineageIds: () => {
    throw new Error('followUpLineageIds needs an orchestration database file')
  },
  unsettledDispatchChains: () => {
    throw new Error('unsettledDispatchChains needs an orchestration database file')
  },
  serverOwnedWorkerRows: (connection, args) =>
    readServerOwnedWorkerRows(connection, args.dispatchIds),
  workerAttentionInputs: (connection, args) =>
    readWorkerAttentionInputs(connection, args.dispatchIds),
  linkedWorkerPrints: (connection, args) => readPrints(connection, args.kept),
  linkedWorkerReportsAndReasons: (connection, args) => ({
    reports: batchDispatchReports(connection, args.reportDispatchIds),
    reasons: readWorkerDockReasons(connection, args.reasonDispatchIds)
  }),
  botItemCommentMail: () => {
    throw new Error('botItemCommentMail needs an orchestration database file')
  },
  unreadReportDispatches: () => {
    throw new Error('unreadReportDispatches needs an orchestration database file')
  },
  inboxReply: readInboxReply,
  // Why: importing this query here would load it on main; only the thread runs it.
  workerHandoffs: () => {
    throw new Error('workerHandoffs needs an orchestration database file')
  },
  remoteWorkPending: () => {
    throw new Error('remoteWorkPending needs an orchestration database file')
  },
  mailboxesHoldingMail: () => {
    throw new Error('mailboxesHoldingMail needs an orchestration database file')
  },
  orchestrationDailyOutcomes: () => {
    throw new Error('orchestrationDailyOutcomes must run on the reader worker thread')
  },
  automationRunsDailyOutcomes: () => {
    throw new Error('automationRunsDailyOutcomes must run on the reader worker thread')
  }
}

/** The file a connection reads; empty for an in-memory database. */
export function orchestrationDbFile(connection: OrchestrationDbConnection): string {
  const main = connection.db
    .prepare('PRAGMA database_list')
    .all()
    .find((row) => row.name === 'main')
  return typeof main?.file === 'string' ? main.file : ''
}

export class OrchestrationReaderClient {
  private readonly queue: WorkerThreadRequestQueue<
    OrchestrationReaderRequest,
    OrchestrationReaderResponse
  >
  private readonly files = new WeakMap<OrchestrationDbConnection, string>()

  constructor(
    factory: WorkerThreadFactory = spawnOrchestrationReader,
    private readonly timeoutMs = READ_TIMEOUT_MS
  ) {
    this.queue = new WorkerThreadRequestQueue({
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      maxConsecutiveDeaths: 2,
      queueCap: {
        maxQueuedCalls: MAX_QUEUED_READS,
        describeFull: (request) => `too many waiting reads, ${request.read} refused`
      },
      // A timed-out read can still be inside SQLite; never start a second thread beside it.
      awaitRetirement: true,
      createUnavailableError: (message) => new Error(`orchestration read failed: ${message}`),
      describeTimeout: (ms) => `the orchestration reader timed out after ${ms}ms`,
      describeExit: (code) => `the orchestration reader exited with code ${code}`,
      describeCrashLoop: (lastError) => `the orchestration reader crashed repeatedly: ${lastError}`,
      onUnavailable: (error) => console.error('[orchestration] reader thread unavailable:', error)
    })
  }

  /** `connection` is main's own, which has created and migrated the file the thread opens. */
  async read<K extends OrchestrationReadName>(
    connection: OrchestrationDbConnection,
    read: K,
    args: OrchestrationReads[K]['args'],
    /** Withdraws the read while it is still queued; a read already running finishes. */
    signal?: AbortSignal
  ): Promise<OrchestrationReads[K]['value']> {
    let path = this.files.get(connection)
    if (path === undefined) {
      path = orchestrationDbFile(connection)
      this.files.set(connection, path)
    }
    if (!path) {
      signal?.throwIfAborted()
      return IN_PLACE[read](connection, args)
    }
    return this.readFile(path, read, args, signal)
  }

  /** Dispatches a read-only query against an explicit database file path, never in-place. */
  async readFile<K extends OrchestrationReadName>(
    path: string,
    read: K,
    args: OrchestrationReads[K]['args'],
    signal?: AbortSignal
  ): Promise<OrchestrationReads[K]['value']> {
    if (!path) {
      throw new Error(`orchestration read failed: ${read} requires a database file path`)
    }
    const response = await this.queue.dispatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` share K, which the union cannot correlate.
      (id) => ({ id, path, read, args }) as OrchestrationReaderRequest,
      this.timeoutMs,
      signal,
      undefined,
      true
    )
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the thread answers `read` with its own value type.
    return response.value as OrchestrationReads[K]['value']
  }

  dispose(): void {
    this.queue.dispose()
  }

  /** Disposes and resolves once the thread, and the connection it holds, are gone. */
  async close(): Promise<void> {
    this.queue.dispose()
    await this.queue.retired()
  }
}

let shared: OrchestrationReaderClient | null = null

/** The process's one orchestration reader. */
export function orchestrationReader(): OrchestrationReaderClient {
  shared ??= new OrchestrationReaderClient()
  return shared
}

/** Stops waiting for a read once its signal aborts; one already running still finishes. */
export function readUntilAborted<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    read,
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  ])
}

/** At quit, before the file is replaced: the thread's idle connection would otherwise keep it open. */
export async function closeOrchestrationReader(): Promise<void> {
  const client = shared
  shared = null
  // A thread that failed to retire may still hold the file; the swap then finds it busy.
  await client?.close().catch(() => {})
}
