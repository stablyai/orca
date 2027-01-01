import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import type { WorkerListResult } from '#shared/orchestration/workers/orchestration-worker-view-results'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { RpcDispatcher } from '../../../../dispatcher'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import {
  createWorkerReleaseFixture,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'
import { sendResult } from '../../../../../orchestration/federation/federation-send-interrupt-capability'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { getRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import { recordRemoteStart } from '../../../../../orchestration/db/remote-owned/remote-placements'
import { closeRemoteRunLink, openRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'

const EVENT_WAIT = { timeout: 20_000, interval: 50 }

const unreachable = () =>
  new RemoteRuntimeClientError('remote_runtime_unavailable', 'Could not connect.', {
    pairingStage: 'connect'
  })

let home: WorkerReleaseFixture
let server: WorkerReleaseFixture
let replies: ('lost' | 'answered' | Error)[]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  home = createWorkerReleaseFixture()
  server = createWorkerReleaseFixture()
  vi.spyOn(
    home.runtime.parts.orchestration,
    'ensureOrchestrationFederationRelay'
  ).mockImplementation(() => {})
  vi.spyOn(home.runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
    environmentId: 'env_server',
    name: 'server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  const dispatcher = new RpcDispatcher({ runtime: server.runtime, methods: ORCHESTRATION_METHODS })
  vi.spyOn(home.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
    async (_server, method, params, _timeoutMs, envelope) => {
      if (method === 'status.get') {
        return { capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY] }
      }
      const reply = replies.shift() ?? unreachable()
      if (reply instanceof Error) {
        throw reply
      }
      const answer = dispatcher.dispatch(
        {
          id: 'start',
          authToken: 'fixture',
          method,
          params: JSON.parse(JSON.stringify(params)),
          ...envelope,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        },
        {
          authenticatedCallerFingerprint: 'fp_home',
          pairedDeviceId: 'device_home',
          clientKind: 'runtime'
        }
      )
      if (reply === 'lost') {
        await vi.waitFor(
          () => expect(server.runtime.parts.launches.createTerminal).toHaveBeenCalled(),
          EVENT_WAIT
        )
        throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection closed.', {
          pairingStage: 'runtime'
        })
      }
      return sendResult(await answer)
    }
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  home.db.close()
  server.db.close()
})

const start = (params: Record<string, unknown> = {}, requestId = 'request_1') =>
  startRemoteOwnedWorker(
    home.runtime,
    WorkerStartParams.parse({
      from: 'term_coord',
      on: 'server',
      worktree: 'id:repo::worktree',
      spec: 'Fix the login page',
      agent: 'codex',
      ...params
    }),
    { runtime: home.runtime },
    requestId
  )

const repliesUsed = () => vi.waitFor(() => expect(replies).toEqual([]), EVENT_WAIT)

/** A start the server took, whose reply never came home; its Task stays reserved here. */
async function lostStart(): Promise<string> {
  replies = ['lost', unreachable()]
  const failed = expect(start()).rejects.toMatchObject({ message: 'Connection closed.' })
  await repliesUsed()
  await vi.advanceTimersByTimeAsync(100_000)
  await failed
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects only task_id.
  const placement = home.db.db.prepare('SELECT task_id FROM remote_placements').get() as {
    task_id: string
  }
  return placement.task_id
}

async function workerList(run = home.activeRunId): Promise<WorkerListResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.workerList returns WorkerListResult.
  return (await home.call('orchestration.workerList', {
    run,
    paginate: true
  })) as WorkerListResult
}

it('lists a start whose server stopped before answering, with its server and pending state', async () => {
  const taskId = await lostStart()

  const list = await workerList()
  expect(list.workers).toEqual([
    expect.objectContaining({
      dispatchId: taskId,
      taskId,
      runId: home.activeRunId,
      workerState: 'sent, no answer yet',
      dispatchStatus: 'pending',
      server: { environmentId: 'env_server', name: 'server', asOf: expect.any(String) }
    })
  ])
  expect(list.page?.total).toBe(1)
})

it('lists a start that never left this Orca as not sent, still naming its server', async () => {
  replies = [unreachable()]
  await expect(start()).rejects.toMatchObject({ message: 'Could not connect.' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects only task_id.
  const placement = home.db.db.prepare('SELECT task_id FROM remote_placements').get() as {
    task_id: string
  }

  const list = await workerList()
  expect(list.workers).toEqual([
    expect.objectContaining({
      taskId: placement.task_id,
      workerState: 'not sent',
      server: expect.objectContaining({ name: 'server' })
    })
  ])
})

it('drops the pending row once the server Dispatch is recorded, without listing it twice', async () => {
  const taskId = await lostStart()
  const placement = getRemotePlacement(home.db, taskId)!
  recordRemoteStart(home.db, {
    conversationId: placement.conversation_id,
    taskId,
    dispatchId: 'ctx_late',
    requestKey: placement.request_key
  })

  const list = await workerList()
  expect(list.workers).toHaveLength(1)
  expect(list.workers[0]).toMatchObject({
    dispatchId: 'ctx_late',
    taskId,
    workerState: 'pending',
    dispatchStatus: 'pending',
    server: expect.objectContaining({ name: 'server' })
  })
  expect(list.page?.total).toBe(1)
})

it('lists only reserved starts in the requested Run and under open links', async () => {
  const other = home.db.runs.createRun({
    objective: 'Another Run',
    coordinatorHandle: 'term_other',
    coordinatorPaneKey: null
  })
  const link = openRemoteRunLink(home.db, other.id, {
    environmentId: 'env_server',
    name: 'server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  home.db.tasks.createTask({ id: 'task_other', spec: 'Other work', runId: other.id })
  home.db.db
    .prepare(
      `INSERT INTO remote_placements (task_id, run_id, environment_id, conversation_id, state,
         request_key, prior_task_status, created_at) VALUES (?, ?, ?, ?, 'reserved', ?, 'ready', ?)`
    )
    .run(
      'task_other',
      other.id,
      link.environment_id,
      link.conversation_id,
      'req_other',
      '2027-01-02 00:00:00'
    )

  expect((await workerList(other.id)).workers.map((worker) => worker.taskId)).toEqual([
    'task_other'
  ])
  expect((await workerList(home.activeRunId)).workers).toEqual([])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.workerList returns WorkerListResult.
  const allRuns = (await home.call('orchestration.workerList', {
    paginate: true
  })) as WorkerListResult
  expect(allRuns.workers.map((worker) => worker.taskId)).toEqual(['task_other'])

  closeRemoteRunLink(home.db, link.conversation_id, 'Pairing re-made.')
  const afterClose = await workerList(other.id)
  expect(afterClose.workers).toEqual([])
  expect(afterClose.page?.total).toBe(0)
})
