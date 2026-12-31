// Incident (#58290) & live 1.4.296-hourly orchestration stall incident:
// 1. Batched worker reads (`tasks`, `worker_dispatches`, `attempt_observation_facts`,
//    `worker_terminal_resources`, `federated_dispatches`, `dispatchesCreatedByAny`) stay off the
//    runtime's main thread on the orchestration reader and survive the thread boundary.
// 2. `dispatchWorkerRows` compacts huge Task `spec`/`result` payloads on the reader thread so
//    MessagePort serialization stays bounded while preserving `title` and clipped `summary`.
// 3. `readDispatchFleetEvidence` drops unrelated `structuredHost` status rows while keeping
//    non-structured rows, structured workers' own panes, and chat assignees' `/clear` successors.
// 4. `resolveStructuredWorkerAuthority` memoizes per `StructuredWorkerReadContext` without double
//    `worker_terminal_resources` lookups on cold misses.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wrapIo } from '#shared/testing/operation-count.test-support'
import type { BotWorkRuntime } from '../../../../bots/work/bot-work-runtime'
import { readSessionWorkers } from '../../../rpc/methods/orchestration/worker/session-workers-method'
import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import {
  ORCHESTRATION_SESSION_WORKERS_LIMIT,
  sessionWorkerIsRunning
} from '#shared/orchestration-session-workers'
import { DISPATCHES_CREATED_BY_ANY_SQL } from './dispatches-created-by-any-read'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../orchestration-db'
import { orchestrationReader } from '../reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../reader-worker/orchestration-reader-protocol'

const WORKER_RECORD_SQL =
  /\b(?:FROM|JOIN)\s+(?:tasks|worker_dispatches|attempt_observation_facts|worker_terminal_resources|federated_dispatches)\b/i

let db: OrchestrationDb
let dir: string
let filename: string
let readerReads: string[]
let readerResponseSizes: number[]
let mainWorkerRecordSql: string[]

function createSessionWorker(
  session: OrcaSessionId,
  label: string,
  options: { open?: boolean; connector?: boolean } = {}
): string {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: label, taskTitle: label })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: {
      kind: 'session',
      orcaSessionId: session,
      ...(options.connector ? { turnSource: 'connector' as const } : {})
    },
    maxDepth: 50,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  if (options.open) {
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  } else {
    db.dispatchCompletion.failDispatch(dispatch.id, `ended ${label}`, { workerProcessExited: true })
  }
  return dispatch.id
}

function createRuntime(): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      host: { getAgentStatusSnapshotFn: null }
    }
  } as unknown as BotWorkRuntime
}

/** The thread boundary without the thread: the reader's own read-only connection and a structured clone. */
function watchReader(): void {
  const handleRead = wrapIo('rpc', handleOrchestrationRead)
  readerReads = []
  readerResponseSizes = []
  let id = 0
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
    readerReads.push(read)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = { id: (id += 1), path: filename, read, args } as OrchestrationReaderRequest
    const response = structuredClone(handleRead(structuredClone(request)))
    if (!response.ok) {
      throw new Error(response.error)
    }
    readerResponseSizes.push(
      JSON.stringify(response.value, (_key, value) =>
        value instanceof Map ? [...value.entries()] : value
      ).length
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
    return response.value as never
  })
}

function watchThreads(): void {
  watchReader()
  mainWorkerRecordSql = []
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
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    closeOrchestrationReader()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps an old open worker after 900 finished workers, newest first, excluding other chats and using the creator indexes', async () => {
    const sessionA = testOrcaSessionId('01950000-0000-7000-8000-0000000000a1')
    const sessionB = testOrcaSessionId('01950000-0000-7000-8000-0000000000b2')
    const oldOpenId = createSessionWorker(sessionA, 'old open', { open: true })
    const otherOpenId = createSessionWorker(sessionB, 'other open', { open: true })
    const otherFinishedId = createSessionWorker(sessionB, 'other finished')
    const finishedIds: string[] = []
    for (let i = 0; i < 900; i += 1) {
      finishedIds.push(createSessionWorker(sessionA, `finished ${i}`))
    }

    watchThreads()
    const workers = await readSessionWorkers(createRuntime(), sessionA)

    const expectedIds = [
      ...finishedIds.slice(-ORCHESTRATION_SESSION_WORKERS_LIMIT).toReversed(),
      oldOpenId
    ]
    expect(workers).toHaveLength(51)
    expect(workers.map((worker) => worker.dispatchId)).toEqual(expectedIds)
    expect(sessionWorkerIsRunning(workers.at(-1)!)).toBe(true)
    expect(
      workers.some(
        (worker) => worker.dispatchId === otherOpenId || worker.dispatchId === otherFinishedId
      )
    ).toBe(false)
    expect(readerReads).toEqual(['dispatchWorkerListing', 'dispatchWorkerRows'])
    expect(mainWorkerRecordSql).toEqual([])

    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${DISPATCHES_CREATED_BY_ANY_SQL}`)
      .all(JSON.stringify([sessionA]), JSON.stringify([]), ORCHESTRATION_SESSION_WORKERS_LIMIT)
      .map((row) =>
        typeof row === 'object' && row !== null && 'detail' in row ? String(row.detail) : ''
      )
    expect(plan.some((line) => line.includes('idx_dispatch_creator_orca_session_id'))).toBe(true)
    expect(plan.some((line) => line.includes('idx_dispatch_active_creator_orca_session'))).toBe(
      true
    )
    expect(plan.some((line) => /SCAN dispatch_contexts\b/.test(line))).toBe(false)
  })
})
