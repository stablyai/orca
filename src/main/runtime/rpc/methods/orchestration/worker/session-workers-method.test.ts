import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  ORCHESTRATION_SESSION_WORKERS_LIMIT,
  sessionWorkerIsRunning
} from '../../../../../../shared/orchestration-session-workers'
import { DISPATCHES_CREATED_BY_ANY_SQL } from '../../../../orchestration/db/dispatch-context/dispatches-created-by-any-read'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { readSessionWorkers, type SessionWorkersRuntime } from './session-workers-method'

const SESSION_A = testOrcaSessionId('01950000-0000-7000-8000-0000000000a1')
const SESSION_B = testOrcaSessionId('01950000-0000-7000-8000-0000000000b2')

let db: OrchestrationDb

function createRuntime(): SessionWorkersRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local workers without terminals read only the DB and an empty status snapshot.
  return {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => []
  } as unknown as SessionWorkersRuntime
}

function createWorker(
  session: typeof SESSION_A,
  label: string,
  options: { open?: boolean; connector?: boolean } = {}
): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: label, taskTitle: label })
  const { dispatch } = db.createStartingWorkerDispatch({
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
    db.markWorkerDispatchReady(dispatch.id)
  } else {
    db.failDispatch(dispatch.id, `ended ${label}`, { workerProcessExited: true })
  }
  return dispatch.id
}

describe('readSessionWorkers', () => {
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
  })

  it('keeps an old open worker after 900 finished workers, newest first, excluding other chats and using the creator indexes', async () => {
    const oldOpenId = createWorker(SESSION_A, 'old open', { open: true })
    const otherOpenId = createWorker(SESSION_B, 'other open', { open: true })
    const otherFinishedId = createWorker(SESSION_B, 'other finished')
    const finishedIds: string[] = []
    for (let i = 0; i < 900; i += 1) {
      finishedIds.push(createWorker(SESSION_A, `finished ${i}`))
    }

    const preparedSql: string[] = []
    const prepare = db.db.prepare.bind(db.db)
    vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      preparedSql.push(sql)
      return prepare(sql)
    })

    const workers = await readSessionWorkers(createRuntime(), SESSION_A)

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

    // Verify the executed creator query uses both creator indexes rather than scanning finished history.
    expect(preparedSql).toContain(DISPATCHES_CREATED_BY_ANY_SQL)
    const plan = db.db
      .prepare(`EXPLAIN QUERY PLAN ${DISPATCHES_CREATED_BY_ANY_SQL}`)
      .all(JSON.stringify([SESSION_A]), JSON.stringify([]), ORCHESTRATION_SESSION_WORKERS_LIMIT)
      .map((row) =>
        typeof row === 'object' && row !== null && 'detail' in row ? String(row.detail) : ''
      )
    expect(plan.some((line) => line.includes('idx_dispatch_creator_orca_session_id'))).toBe(true)
    expect(plan.some((line) => line.includes('idx_dispatch_active_creator_orca_session'))).toBe(
      true
    )
    expect(plan.some((line) => /SCAN dispatch_contexts\b/.test(line))).toBe(false)
  })

  it('returns an old open connector worker in a connector-only read after 900 finished workers', async () => {
    const oldOpenConnectorId = createWorker(SESSION_A, 'old open connector', {
      open: true,
      connector: true
    })
    createWorker(SESSION_A, 'old open non-connector', { open: true })
    for (let i = 0; i < 900; i += 1) {
      createWorker(SESSION_A, `finished ${i}`)
    }
    const recentConnectorId = createWorker(SESSION_A, 'recent finished connector', {
      connector: true
    })

    const workers = await readSessionWorkers(createRuntime(), SESSION_A, { connectorOnly: true })

    expect(workers.map((worker) => worker.dispatchId)).toEqual([
      recentConnectorId,
      oldOpenConnectorId
    ])
    expect(sessionWorkerIsRunning(workers[1]!)).toBe(true)
  })
})
