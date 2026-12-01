// Read-only orchestration queries on their own thread: a contended or slow database waits there, not on
// the runtime's loop. Started on first use, released when idle. Tests with an in-memory database inject
// their reader; a failed, timed-out or crashed read never moves onto the runtime's thread.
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
import { readConnectorWorkerCandidates } from '../connector-workers/connector-worker-candidates'
import { readWorkerTerminalListPage } from '../worker-terminal/worker-terminal-list-page-read'
import { readWorkerReportWaitRows } from '../worker-terminal/worker-report-wait-rows-read'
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

type InProcessOrchestrationReads = {
  [K in OrchestrationReadName]: (
    connection: OrchestrationDbConnection,
    args: OrchestrationReads[K]['args']
  ) => OrchestrationReads[K]['value']
}

const IN_PLACE: Pick<
  InProcessOrchestrationReads,
  'connectorWorkerCandidates' | 'workerTerminalListPage' | 'workerReportWaitRows'
> = {
  connectorWorkerCandidates: (connection, args) =>
    readConnectorWorkerCandidates(connection, args.sessionIds, args.now),
  workerTerminalListPage: (connection, args) => readWorkerTerminalListPage(connection, args),
  workerReportWaitRows: (connection, args) => readWorkerReportWaitRows(connection, args.runId)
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
    private readonly timeoutMs = READ_TIMEOUT_MS,
    private readonly inPlace: Partial<InProcessOrchestrationReads> = {}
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the three default in-process reads are present in IN_PLACE.
      const inPlace = this.inPlace[read] ?? IN_PLACE[read as keyof typeof IN_PLACE]
      if (!inPlace) {
        throw new Error(`orchestration read ${read} needs a test in-process reader`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mapped handler shares K with read and args.
      return (inPlace as InProcessOrchestrationReads[K])(connection, args)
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

/** At quit, before the file is replaced: the thread's idle connection would otherwise keep it open. */
export async function closeOrchestrationReader(): Promise<void> {
  const client = shared
  shared = null
  // A thread that failed to retire may still hold the file; the swap then finds it busy.
  await client?.close().catch(() => {})
}

/** Test composition for an in-memory orchestration database, which a worker thread cannot open. */
export function installInProcessOrchestrationReaderForTest(
  inPlace: Partial<InProcessOrchestrationReads>
): () => void {
  if (shared) {
    throw new Error('The orchestration reader is already installed.')
  }
  shared = new OrchestrationReaderClient(undefined, READ_TIMEOUT_MS, inPlace)
  return () => {
    shared?.dispose()
    shared = null
  }
}
