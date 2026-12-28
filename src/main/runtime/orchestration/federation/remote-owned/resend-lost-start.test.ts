import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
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
import { sendResult } from '../federation-send-interrupt-capability'
import { PAIRED_SEND_PEERS, passSendGuard } from './paired-send.test-fixture'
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
    ...PAIRED_SEND_PEERS,
    pairingRevision: 1
  })
  const dispatcher = new RpcDispatcher({ runtime: server.runtime, methods: ORCHESTRATION_METHODS })
  vi.spyOn(home.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
    async (_server, method, params, _timeoutMs, envelope, options) => {
      if (method === 'status.get') {
        return { capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY] }
      }
      const reply = replies.shift() ?? unreachable()
      if (reply instanceof Error) {
        throw reply
      }
      await passSendGuard(options)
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

const start = () =>
  startRemoteOwnedWorker(
    home.runtime,
    WorkerStartParams.parse({
      from: 'term_coord',
      on: 'server',
      worktree: 'id:repo::worktree',
      spec: 'Fix the login page',
      agent: 'codex'
    }),
    { runtime: home.runtime },
    'request_1'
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
