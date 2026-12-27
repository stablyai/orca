import { afterEach, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { workerTokenLimit } from '#shared/orchestration/workers/worker-token-limit'
import { OrchestrationDb } from '../../db/orchestration-db'
import { spendWorkerTokens, type StopLimitedWorker } from './worker-token-limit-stop'

const COORDINATOR = testOrcaSessionId('8d2e4f60-1a3b-4c5d-9e7f-0a1b2c3d4e5f')
const WORKER = testOrcaSessionId('3c1f7a2e-9b4d-4e6a-8f20-6d5b1c9e7a41')

let db: OrchestrationDb
afterEach(() => db.close())

function startWorker(startOptions: Record<string, unknown>) {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: COORDINATOR
  })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: COORDINATOR },
    maxDepth: 4,
    taskSpec: 'work',
    taskRunId: run.id,
    startOptions,
    runtimeEpoch: 'epoch'
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: formatOrcaSessionAddress(WORKER),
    paneKey: null,
    processIncarnation: null,
    worktreeId: 'repo::worker',
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'external'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  const stops: string[] = []
  const stop: StopLimitedWorker = async (id) => {
    stops.push(id)
    const begun = db.workerStops.beginWorkerStop(id, 'epoch')
    if (begun.disposition === 'already_settled') {
      return { state: begun.worker.state, alreadySettled: true }
    }
    return { state: db.workerStops.settleWorkerStop(id).state, alreadySettled: false }
  }
  const spend = (tokens: number, stopWorker = stop) =>
    spendWorkerTokens(WORKER, tokens, { db, stopWorker, notify: () => {} })
  const worker = () => db.workerDispatches.getWorkerDispatch(dispatch.id)!
  const mail = () =>
    db.db
      .prepare("SELECT payload FROM messages WHERE type = 'escalation' ORDER BY sequence")
      .all()
      .map((row) => JSON.parse(String(row.payload)))
  return { dispatch, spend, stops, worker, mail }
}

it('stops a worker once at its limit and tells the coordinator why', async () => {
  const h = startWorker({ agent: 'claude', tokenLimit: { max: 1000, used: 0 } })
  await h.spend(999)
  expect(h.worker().state).toBe('ready')
  await h.spend(51)
  await h.spend(10)
  expect(h.stops).toEqual([h.dispatch.id])
  expect(h.worker().state).toBe('stopped')
  expect(JSON.parse(h.worker().start_options)).toEqual({
    agent: 'claude',
    tokenLimit: { max: 1000, used: 1050, reached: true }
  })
  expect(h.mail()).toMatchObject([
    { stopReason: 'token_limit', maxTokens: 1000, usedTokens: 1050, dispatchId: h.dispatch.id }
  ])
})

it('tries again after a stop that failed', async () => {
  const h = startWorker({ tokenLimit: { max: 100, used: 0 } })
  await h.spend(100, async () => {
    throw new Error('kept open')
  })
  expect(h.worker().state).toBe('ready')
  await h.spend(1)
  expect(h.worker().state).toBe('stopped')
  expect(workerTokenLimit(JSON.parse(h.worker().start_options))?.used).toBe(101)
  expect(h.mail()).toHaveLength(2)
})

it('leaves a worker without a limit alone', async () => {
  const h = startWorker({ agent: 'claude' })
  await h.spend(1_000_000_000)
  expect(h.stops).toEqual([])
  expect(h.worker()).toMatchObject({ state: 'ready', start_options: '{"agent":"claude"}' })
})

it('sends nothing when the worker settled before the stop', async () => {
  const h = startWorker({ tokenLimit: { max: 100, used: 0 } })
  await h.spend(100, async () => ({ state: 'completed', alreadySettled: true }))
  expect(h.mail()).toEqual([])
})
