import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { WorkerStartParams } from '#shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import {
  createWorkerReleaseFixture,
  deferred,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { OrchestrationError } from '../../orchestration-error'
import { UnsentRequestError } from '../unsent-request-error'
import { ensureMutationReceiptCapacity } from '../../db/mutation-receipts/mutation-receipt-capacity'
import { getRemotePlacement } from '../../db/remote-owned/remote-placement-hold'
import { settleRemoteAttemptHere } from '../../db/remote-owned/remote-placements'
import { sendResult } from '../federation-send-interrupt-capability'
import { startRemoteOwnedWorker } from './remote-owned-start'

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
        return {
          capabilities: [
            ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
            ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
          ]
        }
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

// Each check also moves the fake clock on, so the delay between resends passes.
const repliesUsed = () => vi.waitFor(() => expect(replies).toEqual([]), EVENT_WAIT)

it('joins the start still running on the server when its connection drops', async () => {
  const workerTerminal = deferred<void>()
  const terminal = { handle: 'term_worker', worktreeId: 'repo::worktree', title: 'worker' }
  vi.mocked(server.runtime.parts.launches.createTerminal).mockImplementation(async () => {
    await workerTerminal.promise
    return terminal
  })
  replies = ['lost', unreachable(), 'answered']
  const started = start()
  await repliesUsed()
  workerTerminal.resolve()

  expect(await started).toMatchObject({ state: 'ready' })
  expect(server.runtime.parts.launches.createTerminal).toHaveBeenCalledTimes(1)
})

const heldPlacements = () =>
  home.db.db.prepare('SELECT state, never_sent_at FROM remote_placements').all()

it('keeps the Task held when the server never comes back after a sent start', async () => {
  replies = ['lost', unreachable()]
  const failed = expect(start()).rejects.toMatchObject({ message: 'Connection closed.' })
  await repliesUsed()
  await vi.advanceTimersByTimeAsync(100_000)
  await failed

  expect(heldPlacements()).toEqual([{ state: 'reserved', never_sent_at: null }])
})

it.each([
  [
    'access was revoked',
    new RemoteRuntimeClientError('unauthorized', 'Access revoked.', {
      pairingStage: 'access-grant'
    })
  ],
  [
    'a person disconnected the server',
    new UnsentRequestError('runtime_manually_disconnected', 'Disconnected.')
  ],
  [
    'the server refuses the contract',
    new OrchestrationError('orchestration_migration_required', 'Older contract.', {
      effectsApplied: false
    })
  ]
])(
  'stops resending with the first error and keeps the Task held when %s',
  async (_case, refusal) => {
    replies = ['lost', refusal, 'answered']
    const failed = expect(start()).rejects.toMatchObject({ message: 'Connection closed.' })
    await vi.waitFor(() => expect(replies).toEqual(['answered']), EVENT_WAIT)
    await vi.advanceTimersByTimeAsync(2_000)
    await failed

    expect(replies).toEqual(['answered'])
    expect(heldPlacements()).toEqual([{ state: 'reserved', never_sent_at: null }])
  }
)

type Started = { taskId: string; dispatchId: string }

/** A worker that ended on the server, and the retry of it that a test then loses. */
async function endedAttempt(
  kind?: 'reviewer'
): Promise<Started & { retry: (requestId: string) => Promise<unknown> }> {
  replies = ['answered']
  const { taskId, dispatchId } = Object(await start(kind ? { kind } : {}))
  server.db.workerStops.beginWorkerStop(dispatchId, 'epoch')
  server.db.workerStops.settleWorkerStop(dispatchId)
  settleRemoteAttemptHere(home.db, dispatchId, 'stopped')
  const retry = (requestId: string) =>
    start({ spec: undefined, task: taskId, retryOf: dispatchId }, requestId)
  return { taskId, dispatchId, retry }
}

const taskStatus = (taskId: string) => home.db.tasks.getTask(taskId)?.status

const abandon = (dispatch: string, requestId: string) =>
  new RpcDispatcher({ runtime: home.runtime, methods: ORCHESTRATION_METHODS }).dispatch({
    id: 'abandon',
    authToken: 'fixture',
    method: 'orchestration.workerAbandon',
    params: { dispatch },
    orchestrationRequestId: requestId,
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
  })

async function loseRetry(retry: Promise<unknown>, sent: typeof replies): Promise<void> {
  replies = sent
  const failed = expect(retry).rejects.toBeInstanceOf(OrchestrationError)
  await repliesUsed()
  await vi.advanceTimersByTimeAsync(100_000)
  await failed
}

it('leaves a retry still being resent to run when the attempt it retries is abandoned', async () => {
  const { taskId, dispatchId, retry } = await endedAttempt()
  vi.mocked(server.runtime.parts.launches.createTerminal).mockClear()
  replies = [
    new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection closed.', {
      pairingStage: 'runtime'
    })
  ]
  const live = retry('request_live')
  await vi.waitFor(() => expect(replies).toEqual([]), { timeout: 20_000, interval: 1 })

  replies = ['answered']
  expect(await abandon(dispatchId, 'request_abandon')).toMatchObject({ ok: true })
  expect(replies).toEqual([])
  expect(taskStatus(taskId)).toBe('dispatched')

  replies = ['answered']
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await live).toMatchObject({ state: 'ready', taskId })
  expect(server.runtime.parts.launches.createTerminal).toHaveBeenCalledTimes(1)
})

it('frees a Task whose lost retry the server never took, and refuses that retry if it arrives late', async () => {
  const { taskId, dispatchId, retry } = await endedAttempt()
  const dropped = new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection closed.', {
    pairingStage: 'runtime'
  })
  const lost = retry('request_lost')
  await loseRetry(lost, [dropped])
  const call = vi.mocked(home.runtime.parts.orchestration.callOrchestrationWorkerServer)
  const lateStart = call.mock.calls.findLast(
    ([, method]) => method === 'orchestration.workerStart'
  )!

  // No answer proves nothing: the retry may be running there.
  expect(await abandon(dispatchId, 'request_unanswered')).toMatchObject({ ok: false })
  expect(taskStatus(taskId)).toBe('dispatched')

  // Nor does a taken key alone: the server may have forgotten that it started the retry.
  replies = ['answered']
  expect(await abandon(dispatchId, 'request_half_answered')).toMatchObject({ ok: false })
  expect(taskStatus(taskId)).toBe('dispatched')

  replies = ['answered', 'answered', 'answered']
  expect(await abandon(dispatchId, 'request_abandon')).toMatchObject({ ok: true })
  expect(replies).toEqual([])
  expect(taskStatus(taskId)).toBe('blocked')

  replies = ['answered']
  await expect(call(...lateStart)).rejects.toMatchObject({ code: 'request_mismatch' })
  expect(server.runtime.parts.launches.createTerminal).toHaveBeenCalledTimes(1)

  replies = ['answered']
  expect(await retry('request_again')).toMatchObject({ state: 'ready', taskId })
})

it.each([
  ['still holds', false],
  ['has pruned', true]
])('adopts a lost retry whose receipt the server %s', async (_receipt, pruned) => {
  const { taskId, dispatchId, retry } = await endedAttempt('reviewer')
  home.db.tasks.setTaskKind(taskId, null)
  vi.mocked(server.runtime.parts.launches.createTerminal).mockClear()
  await loseRetry(retry('request_lost'), ['lost'])
  if (pruned) {
    server.db.db.exec(`UPDATE mutation_receipts SET updated_at = datetime('now', '-31 days')`)
    ensureMutationReceiptCapacity(server.db.db)
    expect(server.db.db.prepare('SELECT 1 FROM mutation_receipts').all()).toEqual([])
  }

  replies = ['answered', 'answered', 'answered']
  expect(await abandon(dispatchId, 'request_abandon')).toMatchObject({ ok: true })
  expect(replies).toEqual([])
  expect(taskStatus(taskId)).toBe('dispatched')
  const running = server.db.dispatches.getDispatchContext(taskId)!.id
  expect(running).not.toBe(dispatchId)
  expect(getRemotePlacement(home.db, taskId)).toMatchObject({
    state: 'accepted',
    dispatch_id: running
  })
  expect(home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
  await expect(retry('request_again')).rejects.toThrow('latest attempt')
})

it('settles a Task whose retry was never sent, and lets that retry be resent', async () => {
  const { taskId, dispatchId, retry } = await endedAttempt()
  await loseRetry(retry('request_offline'), [unreachable()])
  expect(await abandon(dispatchId, 'request_abandon')).toMatchObject({ ok: true })
  expect(taskStatus(taskId)).toBe('blocked')

  await loseRetry(retry('request_unsent'), [unreachable()])
  expect(home.db.taskStatus.updateTaskStatus(taskId, 'failed')?.status).toBe('failed')

  replies = ['answered']
  expect(await retry('request_unsent')).toMatchObject({ state: 'ready', taskId })
})
