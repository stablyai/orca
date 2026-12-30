// Pipeline run state lives in its own file beside the orchestration database; its SQL runs on the
// pipeline store worker, never on the runtime's thread.
import { dirname, join } from 'node:path'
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
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  PipelineRunRow,
  PipelineStoreOp,
  PipelineStoreOps,
  PipelineStoreRequest,
  PipelineStoreResponse
} from './pipeline-store-protocol'

const WORKER_ENTRY_FILENAME = 'pipeline-store-worker-entry.js'
const CALL_TIMEOUT_MS = 10_000
const IDLE_TEARDOWN_MS = 60_000
const MAX_QUEUED_CALLS = 200

function spawnPipelineStoreWorker(): WorkerRequestTransport {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-pipeline-store' }
  )
}

export class PipelineStoreClient {
  private readonly queue: WorkerThreadRequestQueue<PipelineStoreRequest, PipelineStoreResponse>

  constructor(factory: WorkerThreadFactory = spawnPipelineStoreWorker) {
    this.queue = new WorkerThreadRequestQueue({
      name: 'orca-pipeline-store',
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      maxConsecutiveDeaths: 2,
      queueCap: {
        maxQueuedCalls: MAX_QUEUED_CALLS,
        describeFull: (request) => `too many waiting pipeline store calls, ${request.op} refused`
      },
      // A timed-out transaction can still be inside SQLite; never start a second worker beside it.
      awaitRetirement: true,
      createUnavailableError: (message) => new Error(`pipeline store unavailable: ${message}`),
      describeTimeout: (ms) => `the pipeline store worker timed out after ${ms}ms`,
      describeExit: (code) => `the pipeline store worker exited with code ${code}`,
      describeCrashLoop: (lastError) =>
        `the pipeline store worker crashed repeatedly: ${lastError}`,
      onUnavailable: (error) =>
        console.warn('[pipelines] pipeline store worker unavailable:', error)
    })
  }

  async call<K extends PipelineStoreOp>(
    path: string,
    op: K,
    ...args: PipelineStoreOps[K]['args']
  ): Promise<PipelineStoreOps[K]['value']> {
    const response = await this.queue.dispatch(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `op` and `args` share K, which the union cannot correlate.
      (id) => ({ id, path, op, args }) as PipelineStoreRequest,
      CALL_TIMEOUT_MS,
      undefined,
      undefined,
      true
    )
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker answers `op` with its own value type.
    return response.value as PipelineStoreOps[K]['value']
  }

  dispose(): void {
    this.queue.dispose()
  }
}

let shared: PipelineStoreClient | null = null

/** The pipeline database of the profile that owns `db`. */
export function pipelineStoreFile(db: OrchestrationDb): string {
  if (db.dbPath === ':memory:') {
    throw new OrchestrationError(
      'invalid_argument',
      'Pipelines need an orchestration database file'
    )
  }
  return join(dirname(db.dbPath), 'pipelines.db')
}

export type PipelineRuns = {
  [K in PipelineStoreOp]: (
    ...args: PipelineStoreOps[K]['args']
  ) => Promise<PipelineStoreOps[K]['value']>
} & { requireRun: (runId: string) => Promise<PipelineRunRow> }

/** Pipeline run state for `db`'s profile, through the process's one pipeline store worker. */
export function pipelineRuns(db: OrchestrationDb): PipelineRuns {
  const path = pipelineStoreFile(db)
  shared ??= new PipelineStoreClient()
  const client = shared
  const call =
    <K extends PipelineStoreOp>(op: K) =>
    (...args: PipelineStoreOps[K]['args']) =>
      client.call(path, op, ...args)
  const getRun = call('getRun')
  return {
    createRun: call('createRun'),
    getRun,
    listRuns: call('listRuns'),
    stages: call('stages'),
    setStage: call('setStage'),
    claimStage: call('claimStage'),
    addAttempts: call('addAttempts'),
    setStatus: call('setStatus'),
    activeRunIds: call('activeRunIds'),
    requireRun: async (runId) => {
      const run = await getRun(runId)
      if (!run) {
        throw new OrchestrationError('run_not_found', `Pipeline Run not found: ${runId}`)
      }
      return run
    }
  }
}
