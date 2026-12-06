// Incident (perf/orchestration-db-off-main): a main-process profile showed the batched worker reads behind
// session-worker lists and bot linked workers (`SELECT id, run_id, parent_id ... FROM tasks`, the
// worker_dispatches batch, the listing join and observation facts) running synchronously on the
// runtime's thread. This contract keeps them on the orchestration reader: for a file-backed database
// the runtime's own connection prepares none of them, and the answers survive the thread boundary.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorkers } from '../../../../bots/bot-work-workers-read'
import type { BotWorkRuntime } from '../../../../bots/bot-work-runtime'
import { readDispatchWorkers } from '../../../rpc/methods/orchestration/worker/session-workers-method'
import { OrchestrationDb } from '../orchestration-db'
import { orchestrationReader } from '../reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../reader-worker/orchestration-reader-protocol'

const WORKER_RECORD_SQL =
  /\b(?:FROM|JOIN)\s+(?:tasks|worker_dispatches|attempt_observation_facts|worker_terminal_resources)\b/i

let db: OrchestrationDb
let dir: string
let filename: string
let readerReads: string[]
let mainWorkerRecordSql: string[]

function createWorkerChain(hops: number): string[] {
  const ids: string[] = []
  let prev: string | undefined
  for (let i = 0; i < hops; i += 1) {
    const task = db.createTask({ runId: 'run_legacy_local', spec: `Step ${i}`, taskTitle: `T${i}` })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: prev,
      startOptions: { agent: 'codex' }
    })
    db.failDispatch(dispatch.id, `exit ${i}`, { workerProcessExited: true })
    ids.push(dispatch.id)
    prev = dispatch.id
  }
  return ids
}

function createRuntime(): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => []
  } as unknown as BotWorkRuntime
}

/** The thread boundary without the thread: the reader's own read-only connection and a structured clone. */
function watchThreads(): void {
  readerReads = []
  mainWorkerRecordSql = []
  let id = 0
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
    readerReads.push(read)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = { id: (id += 1), path: filename, read, args } as OrchestrationReaderRequest
    const response = structuredClone(handleOrchestrationRead(structuredClone(request)))
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
    return response.value as never
  })
  const prepare = db.db.prepare.bind(db.db)
  vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (WORKER_RECORD_SQL.test(sql)) {
      mainWorkerRecordSql.push(sql)
    }
    return prepare(sql)
  })
}

describe('dispatch worker reads stay off the runtime thread', () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'orca-dispatch-worker-reads-'))
    filename = path.join(dir, 'orchestration.db')
    db = new OrchestrationDb(filename)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    closeOrchestrationReader()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads session workers in two reader reads and no worker-record SQL on the runtime connection', async () => {
    const ids = [createWorkerChain(1)[0], createWorkerChain(1)[0], createWorkerChain(1)[0]]
    watchThreads()

    const workers = await readDispatchWorkers(createRuntime(), ids)

    expect(workers.map((worker) => worker.dispatchId).sort()).toEqual([...ids].sort())
    expect(workers.map((worker) => [worker.state, worker.title])).toEqual([
      ['failed', 'T0'],
      ['failed', 'T0'],
      ['failed', 'T0']
    ])
    expect(readerReads).toEqual(['dispatchWorkerListing', 'dispatchWorkerRows'])
    expect(mainWorkerRecordSql).toEqual([])
  })

  it('reads bot linked workers across follow-up chains in two reader reads', async () => {
    const chains = [createWorkerChain(3), createWorkerChain(2)]
    watchThreads()

    const workers = await readWorkers(createRuntime(), [chains[0][0], chains[1][0]])

    expect(workers.get(chains[0][0])).toMatchObject({
      dispatchId: chains[0][2],
      state: 'failed',
      title: 'T2'
    })
    expect(workers.get(chains[1][0])).toMatchObject({
      dispatchId: chains[1][1],
      state: 'failed',
      title: 'T1'
    })
    expect(readerReads).toEqual(['workerLineageRows', 'dispatchWorkerListing'])
    expect(mainWorkerRecordSql).toEqual([])
  })
})
