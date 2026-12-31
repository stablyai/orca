import { afterEach, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { AgentTokenSpend } from '#shared/agent-session/agent-token-spend'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { workerTokenLimit } from '#shared/orchestration/workers/worker-token-limit'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  spendWorkerTokens,
  stopStartedWorkerAtLimit,
  type StopLimitedWorker
} from './worker-token-limit-stop'

const COORDINATOR = testOrcaSessionId('8d2e4f60-1a3b-4c5d-9e7f-0a1b2c3d4e5f')
const WORKER = testOrcaSessionId('3c1f7a2e-9b4d-4e6a-8f20-6d5b1c9e7a41')

let db: OrchestrationDb
afterEach(() => db.close())

function startWorker(startOptions: Record<string, unknown>, ready = true) {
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
  const settleStart = () => db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  if (ready) {
    settleStart()
  }
  const stops: string[] = []
  const stop: StopLimitedWorker = async (id) => {
    stops.push(id)
    const begun = db.workerStops.beginWorkerStop(id, 'epoch', { retryUnproven: true })
    if (begun.disposition === 'already_settled') {
      return { state: begun.worker.state, alreadySettled: true }
    }
    return { state: db.workerStops.settleWorkerStop(id).state, alreadySettled: false }
  }
  const spend = (used: number | AgentTokenSpend, stopWorker = stop) =>
    spendWorkerTokens(WORKER, typeof used === 'number' ? { tokens: used } : used, {
      db,
      stopWorker,
      notify: () => {}
    })
  const worker = () => db.workerDispatches.getWorkerDispatch(dispatch.id)!
  const mail = () =>
    db.db
      .prepare('SELECT type, subject, body, payload FROM messages ORDER BY sequence')
      .all()
      .map((row) => ({
        type: row.type,
        subject: row.subject,
        body: row.body,
        payload: JSON.parse(String(row.payload))
      }))
  const afterStart = () =>
    stopStartedWorkerAtLimit(dispatch.id, { db, stopWorker: stop, notify: () => {} })
  return { dispatch, spend, stops, worker, mail, settleStart, afterStart }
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
    {
      type: 'escalation',
      payload: {
        stopReason: 'token_limit',
        maxTokens: 1000,
        usedTokens: 1050,
        dispatchId: h.dispatch.id
      }
    }
  ])
})

it('does not count output replayed after a restart again', async () => {
  const h = startWorker({ tokenLimit: { max: 1000, used: 0 } })
  const from = (position: number, stream = 'relay-1') => ({ stream, position })
  await h.spend({ tokens: 300, from: from(7) })
  await h.spend({ tokens: 300, from: from(9) })
  await h.spend({ tokens: 300, from: from(7) })
  await h.spend({ tokens: 300, from: from(9) })
  expect(h.stops).toEqual([])
  await h.spend({ tokens: 100, from: from(3, 'relay-2') })
  expect(workerTokenLimit(JSON.parse(h.worker().start_options))?.used).toBe(700)
  await h.spend({ tokens: 300, from: from(10) })
  expect(h.stops).toEqual([h.dispatch.id])
})

it('stops a worker whose session total passed the limit unseen', async () => {
  const h = startWorker({ tokenLimit: { max: 1000, used: 0 } })
  await h.spend(400)
  await h.spend({ tokens: 0, sessionTotal: 300 })
  expect(workerTokenLimit(JSON.parse(h.worker().start_options))?.used).toBe(400)
  await h.spend({ tokens: 0, sessionTotal: 1000 })
  expect(h.worker().state).toBe('stopped')
})

it('tries again after an unproven stop, and escalates only once', async () => {
  const h = startWorker({ tokenLimit: { max: 100, used: 0 } })
  await h.spend(100, async (id) => {
    db.workerStops.beginWorkerStop(id, 'epoch')
    const { state, last_error } = db.workerStops.markWorkerStopUnknown(id, 'close not proven')
    return { state, alreadySettled: false, lastError: last_error }
  })
  expect(h.worker().state).toBe('stop_unknown')
  await h.spend(1)
  expect(h.worker().state).toBe('stopped')
  expect(workerTokenLimit(JSON.parse(h.worker().start_options))?.used).toBe(101)
  expect(h.mail().map(({ type }) => type)).toEqual(['escalation', 'status'])
})

it('stops a worker that reached its limit while it was starting', async () => {
  const h = startWorker({ tokenLimit: { max: 100, used: 0 } }, false)
  await h.spend(100)
  expect(h.stops).toEqual([])
  h.settleStart()
  await h.afterStart()
  expect(h.worker().state).toBe('stopped')
})

it('names helpers whose stop is unconfirmed', async () => {
  const h = startWorker({ tokenLimit: { max: 100, used: 0 } })
  const helper = { creatorDispatchId: h.dispatch.id, state: 'stop_unknown' }
  await h.spend(100, async () => ({
    state: 'stopped',
    alreadySettled: false,
    helpers: [
      { ...helper, dispatchId: 'ctx_lost', outcome: 'unconfirmed', lastError: 'no answer' },
      { ...helper, dispatchId: 'ctx_kept', outcome: 'kept_open' }
    ]
  }))
  const [message] = h.mail()
  expect(message.subject).toContain('helpers may still run')
  expect(message.body).toContain('ctx_lost (no answer)')
  expect(message.body).not.toContain('ctx_kept')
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
