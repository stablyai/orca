import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import {
  getRemoteDispatch,
  listRemoteDispatches
} from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { getRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import { getRemotePlacement } from '../../db/remote-owned/remote-placement-hold'
import type { RemoteOwnedWorkerState } from '../../../../../shared/orchestration/remote-owned-wire'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { startRemoteOwnedWorker } from './remote-owned-start'
import { gitHubOfRemoteStart } from '../../../../bots/github/worker-without-github'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { sendResult } from '../federation-send-interrupt-capability'

afterEach(() => vi.restoreAllMocks())

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const OTHER_SERVER: OrchestrationWorkerServer = {
  ...SERVER,
  environmentId: 'env_other',
  name: 'other',
  peerFingerprint: 'fp_other'
}

type PairedServer = {
  home: WorkerReleaseFixture
  server: WorkerReleaseFixture
  startOnServer: (params: Record<string, unknown>, requestId: string) => Promise<unknown>
  /** Stops the attempt on the server and imports what its queue sends home. */
  stopOnServer: (dispatchId: string) => void
  /** Imports the server's queue in order, as the relay does, stopping before the first item
   *  `holdBack` names, as a page that ends there would. */
  deliver: (conversationId: string, holdBack?: (item: QueuedState) => boolean) => void
  /** Runs once the server has answered the next start, before that answer reaches this Orca. */
  beforeAnswer: (hook: (conversationId: string) => void) => void
  /** Runs once this Orca has reserved the next start, before the server sees it. */
  beforeServerStart: (hook: () => void) => void
  /** Answers the next start with this instead of starting anything on the server. */
  forgeNextAnswer: (answer: (sent: { adoptTaskId: string }) => unknown) => void
  /** Queue items the server sent that have not come home. */
  undelivered: (conversationId: string) => number
}

type QueuedState = Pick<RemoteOwnedWorkerState, 'dispatch' | 'task'>

async function withPairedServer(
  test: (paired: PairedServer) => Promise<void>,
  options: { capabilities?: readonly string[] } = {}
): Promise<void> {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  try {
    vi.spyOn(
      home.runtime.parts.orchestration,
      'ensureOrchestrationFederationRelay'
    ).mockImplementation(() => {})
    vi.spyOn(
      home.runtime.parts.orchestration,
      'resolveOrchestrationWorkerServer'
    ).mockResolvedValue(SERVER)
    let answerHook: ((conversationId: string) => void) | undefined
    let forged: ((sent: { adoptTaskId: string }) => unknown) | undefined
    const serverDispatcher = new RpcDispatcher({
      runtime: server.runtime,
      methods: ORCHESTRATION_METHODS
    })
    let beforeServerStartHook: (() => void) | undefined
    vi.spyOn(home.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, method, payload, _timeout, meta) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt_server',
            capabilities: options.capabilities ?? [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
            ]
          }
        }
        if (forged) {
          const answer = forged(Object(payload))
          forged = undefined
          return answer
        }
        if (method === 'orchestration.workerStart') {
          const before = beforeServerStartHook
          beforeServerStartHook = undefined
          before?.()
        }
        const answer = await serverDispatcher.dispatch(
          {
            id: 'server_call',
            authToken: 'fixture',
            method,
            params: JSON.parse(JSON.stringify(payload)),
            orchestrationRequestId: meta!.orchestrationRequestId,
            orchestrationPeerRun: meta!.orchestrationPeerRun,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
          },
          {
            authenticatedCallerFingerprint: 'fp_home',
            pairedDeviceId: 'device_home',
            clientKind: 'runtime'
          }
        )
        const hook = answerHook
        answerHook = undefined
        hook?.(meta!.orchestrationPeerRun!.conversationId)
        return sendResult(answer)
      }
    )

    const startOnServer = (params: Record<string, unknown>, requestId: string) =>
      startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({
          from: 'term_coord',
          on: 'server',
          worktree: 'id:repo::worktree',
          ...params
        }),
        { runtime: home.runtime },
        requestId
      )

    const deliver = (conversationId: string, holdBack?: (item: QueuedState) => boolean) => {
      const imported = getRemoteRunLink(home.db, conversationId)!.last_imported_sequence
      for (const item of server.db.relayAcks.listPendingFederationRelay(
        conversationId,
        'to_home'
      )) {
        if (
          item.sequence > imported &&
          item.kind === 'worker_state' &&
          holdBack?.(JSON.parse(item.payload))
        ) {
          return
        }
        importRemoteOwnedItem(home.db, remoteServerPin(SERVER), {
          conversationId,
          sequence: item.sequence,
          messageId: item.message_id,
          kind: item.kind,
          payload: item.payload
        })
      }
    }

    const stopOnServer = (dispatchId: string) => {
      server.db.workerStops.beginWorkerStop(dispatchId, 'epoch')
      server.db.workerStops.settleWorkerStop(dispatchId)
      deliver(getRemoteDispatch(home.db, dispatchId)!.conversation_id)
    }

    await test({
      home,
      server,
      startOnServer,
      stopOnServer,
      deliver,
      beforeAnswer: (hook) => {
        answerHook = hook
      },
      beforeServerStart: (hook) => {
        beforeServerStartHook = hook
      },
      forgeNextAnswer: (answer) => {
        forged = answer
      },
      undelivered: (conversationId) => {
        const imported = getRemoteRunLink(home.db, conversationId)!.last_imported_sequence
        return server.db.relayAcks
          .listPendingFederationRelay(conversationId, 'to_home')
          .filter((item) => item.sequence > imported).length
      }
    })
  } finally {
    home.db.close()
    server.db.close()
  }
}

function lastServerStartPayload(home: WorkerReleaseFixture): unknown {
  return vi
    .mocked(home.runtime.parts.orchestration.callOrchestrationWorkerServer)
    .mock.calls.findLast(([, method]) => method === 'orchestration.workerStart')?.[2]
}

const KIND_CAPABILITIES = [
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
] as const

function startedDispatch(receipt: unknown): { taskId: string; dispatchId: string } {
  if (!isStartReceipt(receipt) || !('taskId' in receipt) || typeof receipt.taskId !== 'string') {
    throw new Error('expected a start receipt from the server')
  }
  return { taskId: receipt.taskId, dispatchId: receipt.dispatchId }
}

/** A start the server answers as failed: its worker's terminal could not be created in the existing workspace there. */
async function failOnServer(
  { server, startOnServer }: PairedServer,
  requestId: string
): Promise<{ taskId: string; dispatchId: string }> {
  vi.mocked(server.runtime.parts.launches.createTerminal).mockRejectedValueOnce(
    new Error('ENOSPC: no space left on device')
  )
  const failed = await startOnServer({ spec: 'fails there', agent: 'codex' }, requestId)
  if (!isStartReceipt(failed) || !('taskId' in failed) || typeof failed.taskId !== 'string') {
    throw new Error('expected a start receipt from the server')
  }
  expect(failed).toMatchObject({ state: 'failed' })
  return { taskId: failed.taskId, dispatchId: failed.dispatchId }
}

const isTerminal = ({ dispatch }: QueuedState) =>
  dispatch.workerState === null
    ? !['pending', 'dispatched'].includes(dispatch.status)
    : ['succeeded', 'failed', 'stopped', 'abandoned'].includes(dispatch.workerState)

function expectSettledFailed(
  home: WorkerReleaseFixture,
  failed: { taskId: string; dispatchId: string }
) {
  expect(getRemoteDispatch(home.db, failed.dispatchId)).toMatchObject({
    status: 'failed',
    worker_state: 'failed',
    last_failure: expect.stringContaining('ENOSPC')
  })
  expect(home.db.tasks.getTask(failed.taskId)).toMatchObject({
    status: 'failed',
    result: expect.stringContaining('ENOSPC')
  })
  expect(getRemotePlacement(home.db, failed.taskId)).toMatchObject({
    state: 'accepted',
    dispatch_id: failed.dispatchId
  })
}

it("keeps a failed-start answer's settlement when the server's earlier queue items come home after it", async () => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    const failed = await failOnServer(paired, 'req_fail')
    const conversationId = getRemoteDispatch(home.db, failed.dispatchId)!.conversation_id

    // Only the items from before the failure arrive: they are older than the answer.
    paired.deliver(conversationId, isTerminal)
    expect(getRemoteRunLink(home.db, conversationId)!.last_imported_sequence).toBeGreaterThan(0)
    expectSettledFailed(home, failed)

    const retried = await paired.startOnServer(
      { task: failed.taskId, retryOf: failed.dispatchId },
      'req_retry_failed'
    )
    if (!isStartReceipt(retried)) {
      throw new Error('expected a start receipt from the server')
    }
    expect(retried).toMatchObject({ state: 'ready', taskId: failed.taskId })

    // The failed attempt's own result comes home after its retry was accepted, on a page that ends
    // just after the retry's first item: inserted before its Task moved, that item carries the
    // failed attempt's Task status, which is no result of the retry's.
    let retryItems = 0
    paired.deliver(
      conversationId,
      ({ dispatch }) => dispatch.id === retried.dispatchId && retryItems++ > 0
    )
    expect(retryItems).toBe(2)
    expect(paired.undelivered(conversationId)).toBeGreaterThan(0)
    expect(getRemoteDispatch(home.db, retried.dispatchId)).toMatchObject({
      status: 'pending',
      worker_state: null
    })
    expect(home.db.tasks.getTask(failed.taskId)).toMatchObject({
      status: 'dispatched',
      result: null
    })
    expect(getRemotePlacement(home.db, failed.taskId)).toMatchObject({
      state: 'accepted',
      dispatch_id: retried.dispatchId
    })

    // The rest of the page comes home, and the Task still waits on its retry.
    paired.deliver(conversationId)
    expect(getRemoteDispatch(home.db, failed.dispatchId)).toMatchObject({
      worker_state: 'failed'
    })
    expect(home.db.tasks.getTask(failed.taskId)?.status).toBe('dispatched')
    expect(getRemoteDispatch(home.db, retried.dispatchId)).toMatchObject({ worker_state: 'ready' })
  })
})

it("rolls back a failed-start answer's whole record when its Task settlement fails", async () => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    vi.spyOn(home.db.workerReports, 'settleRemoteAttemptResult').mockImplementation(() => {
      throw new Error('disk I/O error')
    })

    await expect(failOnServer(paired, 'req_fail')).rejects.toThrow('disk I/O error')

    const taskId = Object(lastServerStartPayload(home)).adoptTaskId
    expect(listRemoteDispatches(home.db, { limit: 1 })).toEqual([])
    expect(getRemotePlacement(home.db, taskId)).toMatchObject({
      state: 'reserved',
      dispatch_id: null
    })
    expect(home.db.tasks.getTask(taskId)).toMatchObject({ status: 'dispatched', result: null })
  })
})

it.each([
  ['another server', OTHER_SERVER],
  ['the same server, for another Task', SERVER]
])(
  "refuses %s's failed-start answer naming a live Dispatch here, which stays as it was",
  async (_, answering) => {
    await withPairedServer(async (paired) => {
      const { home } = paired
      const live = await paired.startOnServer({ spec: 'runs there', agent: 'codex' }, 'req_live')
      if (!isStartReceipt(live) || !('taskId' in live) || typeof live.taskId !== 'string') {
        throw new Error('expected a start receipt from the server')
      }
      const conversationId = getRemoteDispatch(home.db, live.dispatchId)!.conversation_id
      // Its worker's ready state is held back, to come home after the forged answer.
      paired.deliver(conversationId, ({ dispatch }) => dispatch.workerState === 'ready')
      expect(paired.undelivered(conversationId)).toBeGreaterThan(0)
      const before = getRemoteDispatch(home.db, live.dispatchId)
      expect(before).toMatchObject({ status: 'dispatched', worker_state: 'starting' })

      vi.mocked(
        home.runtime.parts.orchestration.resolveOrchestrationWorkerServer
      ).mockImplementation(async (name) =>
        name === SERVER.name || name === SERVER.environmentId ? SERVER : answering
      )
      paired.forgeNextAnswer((sent) => ({
        dispatchId: live.dispatchId,
        taskId: sent.adoptTaskId,
        state: 'failed',
        failedStage: 'terminal',
        lastError: 'forged'
      }))
      await expect(
        paired.startOnServer(
          { on: answering.name, spec: 'unrelated', agent: 'codex' },
          'req_unrelated'
        )
      ).rejects.toThrow(`Dispatch ${live.dispatchId} is recorded here for another server`)

      expect(getRemoteDispatch(home.db, live.dispatchId)).toEqual(before)
      const unrelated = Object(lastServerStartPayload(home)).adoptTaskId
      expect(getRemotePlacement(home.db, unrelated)).toMatchObject({
        state: 'reserved',
        dispatch_id: null
      })
      expect(home.db.tasks.getTask(unrelated)?.status).toBe('dispatched')
      expect(getRemotePlacement(home.db, live.taskId)).toMatchObject({
        state: 'accepted',
        dispatch_id: live.dispatchId
      })

      paired.deliver(conversationId)
      expect(getRemoteDispatch(home.db, live.dispatchId)).toMatchObject({
        conversation_id: conversationId,
        status: 'dispatched',
        worker_state: 'ready',
        last_failure: null
      })
      expect(home.db.tasks.getTask(live.taskId)?.status).toBe('dispatched')
    })
  }
)

it('says no worker started only while no send of that start may have reached the server', async () => {
  await withPairedServer(async ({ home }) => {
    const call = vi.mocked(home.runtime.parts.orchestration.callOrchestrationWorkerServer)
    const answer = call.getMockImplementation()!
    let failures: {
      method: string
      stage: 'connect' | 'runtime'
      code?: string
      data?: object
    }[] = []
    call.mockImplementation(async (...args) => {
      if (args[1] === failures[0]?.method) {
        const { code = 'remote_runtime_unavailable', stage, data } = failures.shift()!
        throw new RemoteRuntimeClientError(code, 'Could not connect.', {
          pairingStage: stage,
          data
        })
      }
      return answer(...args)
    })
    const dispatcher = new RpcDispatcher({ runtime: home.runtime, methods: ORCHESTRATION_METHODS })
    const startMethod = 'orchestration.workerStart'
    const start = (requestId: string) =>
      dispatcher.dispatch({
        id: 'start',
        authToken: 'fixture',
        method: startMethod,
        params: {
          from: 'term_coord',
          on: 'server',
          worktree: 'id:repo::worktree',
          spec: 'Fix the login page',
          agent: 'codex'
        },
        orchestrationRequestId: requestId,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      })
    const noWorker = {
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message: 'Could not connect.',
        data: { startSent: false }
      }
    }

    failures = [{ method: 'status.get', stage: 'connect' }]
    expect(await start('req_check_failed')).toMatchObject(noWorker)

    failures = [{ method: startMethod, stage: 'connect' }]
    expect(await start('req_unsent')).toMatchObject(noWorker)

    // Sent, then its connection dropped: neither it nor its offline retry may claim no worker.
    failures = [
      // The server's own claim about a start proves nothing here.
      { method: startMethod, stage: 'runtime', data: { startSent: false } },
      // Refused before the server reads the resend, which ends the resending.
      { method: startMethod, stage: 'runtime', code: 'unauthorized' }
    ]
    const lost = await start('req_lost')
    failures = [{ method: startMethod, stage: 'connect' }]
    for (const maybeSent of [lost, await start('req_lost')]) {
      expect(maybeSent).toMatchObject({ ok: false, error: { message: 'Could not connect.' } })
      expect(maybeSent).not.toHaveProperty('error.data.startSent')
    }
  })
})

it('frees a Task for a retry when its abandon proves the worker failed, and still takes a result that comes home later', async () => {
  await withPairedServer(async (paired) => {
    const { home, server } = paired
    const live = await paired.startOnServer({ spec: 'runs there', agent: 'codex' }, 'req_live')
    if (!isStartReceipt(live) || !('taskId' in live) || typeof live.taskId !== 'string') {
      throw new Error('expected a start receipt from the server')
    }
    const { taskId, dispatchId } = live
    const conversationId = getRemoteDispatch(home.db, dispatchId)!.conversation_id
    paired.deliver(conversationId)
    const dispatcher = new RpcDispatcher({ runtime: home.runtime, methods: ORCHESTRATION_METHODS })
    const abandon = async (dispatch: string, state: string) => {
      paired.forgeNextAnswer(() => ({ dispatchId: dispatch, state, alreadySettled: true }))
      const answer = await dispatcher.dispatch({
        id: 'abandon',
        authToken: 'fixture',
        method: 'orchestration.workerAbandon',
        params: { dispatch },
        orchestrationRequestId: `req_abandon_${dispatch}_${state}`,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      })
      expect(answer).toMatchObject({ ok: true, result: { state } })
    }

    await abandon(dispatchId, 'succeeded')
    expect(home.db.tasks.getTask(taskId)?.status).toBe('dispatched')

    // The worker ends there, but its queue item has not come home.
    server.db.workerStops.beginWorkerStop(dispatchId, 'epoch')
    server.db.workerStops.settleWorkerStop(dispatchId)
    await abandon(dispatchId, 'failed')
    expect(home.db.tasks.getTask(taskId)?.status).toBe('blocked')

    const retried = await paired.startOnServer({ task: taskId, retryOf: dispatchId }, 'req_retry')
    expect(retried).toMatchObject({ state: 'ready', taskId })
    if (!isStartReceipt(retried)) {
      throw new Error('expected a start receipt from the server')
    }
    paired.deliver(conversationId)
    expect(home.db.tasks.getTask(taskId)?.status).toBe('dispatched')

    server.db.workerReports.settleWorkerReport({
      taskId: server.db.dispatches.getDispatchContextById(retried.dispatchId)!.task_id,
      dispatchId: retried.dispatchId,
      outcome: 'failed',
      result: 'missing credentials'
    })
    await abandon(retried.dispatchId, 'failed')
    expect(home.db.tasks.getTask(taskId)?.status).toBe('blocked')
    paired.deliver(conversationId)
    expect(home.db.tasks.getTask(taskId)).toMatchObject({
      status: 'failed',
      result: 'missing credentials'
    })
  })
})

it('sends a worker role to a server that advertises it and keeps the role on both Tasks', async () => {
  await withPairedServer(
    async (paired) => {
      const { taskId } = startedDispatch(
        await paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_reviewer'
        )
      )
      expect(paired.server.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
      expect(paired.home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
    },
    { capabilities: KIND_CAPABILITIES }
  )
})

it('does not write the initial worker role before the server accepts the start', async () => {
  await withPairedServer(
    async (paired) => {
      let kindsBeforeServer: unknown
      paired.beforeServerStart(() => {
        kindsBeforeServer = paired.home.db.db.prepare('SELECT kind FROM tasks').all()
      })
      const { taskId } = startedDispatch(
        await paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_role_deferred'
        )
      )
      expect(kindsBeforeServer).toEqual([{ kind: null }])
      expect(paired.home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
      expect(paired.server.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
    },
    { capabilities: KIND_CAPABILITIES }
  )
})

it('refuses an explicit worker role on a server that does not advertise it before any start', async () => {
  await withPairedServer(async ({ home, server, startOnServer }) => {
    await expect(
      startOnServer(
        { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
        'req_no_role'
      )
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(listRemoteDispatches(home.db, { limit: 1 })).toEqual([])
    expect(home.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
    expect(server.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  })
})

it('refuses a pre-marked reviewer Task on a server that does not advertise worker roles before any start', async () => {
  await withPairedServer(async ({ home, server, startOnServer }) => {
    const task = home.db.tasks.createTask({
      spec: 'Review the redirect fix',
      runId: home.activeRunId,
      kind: 'reviewer'
    })
    await expect(startOnServer({ task: task.id }, 'req_premarked_reviewer')).rejects.toMatchObject({
      code: 'capability_unsupported'
    })
    expect(listRemoteDispatches(home.db, { limit: 1 })).toEqual([])
    expect(getRemotePlacement(home.db, task.id)).toBeUndefined()
    expect(home.db.tasks.getTask(task.id)?.kind).toBe('reviewer')
    expect(server.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 0 })
  })
})

it('refuses retrying a pre-marked reviewer Task on a server that does not advertise worker roles', async () => {
  await withPairedServer(async (paired) => {
    const { taskId, dispatchId } = await failOnServer(paired, 'req_failed_unmarked')
    paired.home.db.tasks.setTaskKind(taskId, 'reviewer')
    const serverDispatches = paired.server.db.db
      .prepare('SELECT COUNT(*) AS n FROM dispatch_contexts')
      .get()
    await expect(
      paired.startOnServer({ task: taskId, retryOf: dispatchId }, 'req_premarked_retry')
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(
      paired.server.db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()
    ).toEqual(serverDispatches)
    expect(getRemotePlacement(paired.home.db, taskId)?.state).toBe('accepted')
    expect(paired.server.db.tasks.getTask(taskId)?.kind).toBeNull()
    expect(paired.home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
  })
})

it('keeps the accepted reviewer role when a same-request start with a different kind is refused', async () => {
  await withPairedServer(
    async (paired) => {
      const { taskId } = startedDispatch(
        await paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_role_same_key'
        )
      )
      expect(paired.home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')

      await expect(
        paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'worker' },
          'req_role_same_key'
        )
      ).rejects.toMatchObject({ code: 'request_mismatch' })

      expect(paired.home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
      expect(paired.server.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
    },
    { capabilities: KIND_CAPABILITIES }
  )
})

it('keeps the accepted reviewer role when a retry with a different kind is refused by admission', async () => {
  await withPairedServer(
    async (paired) => {
      vi.mocked(paired.server.runtime.parts.launches.createTerminal).mockRejectedValueOnce(
        new Error('ENOSPC: no space left on device')
      )
      const failed = startedDispatch(
        await paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_role_failed'
        )
      )
      expect(paired.home.db.tasks.getTask(failed.taskId)?.kind).toBe('reviewer')

      const other = await paired.startOnServer(
        { spec: 'Ship the schema fields', agent: 'codex' },
        'req_role_used'
      )
      expect(isStartReceipt(other)).toBe(true)
      await expect(
        paired.startOnServer(
          { task: failed.taskId, retryOf: failed.dispatchId, kind: 'worker' },
          'req_role_used'
        )
      ).rejects.toMatchObject({ code: 'request_mismatch' })

      expect(paired.home.db.tasks.getTask(failed.taskId)?.kind).toBe('reviewer')
      expect(paired.server.db.tasks.getTask(failed.taskId)?.kind).toBe('reviewer')
    },
    { capabilities: KIND_CAPABILITIES }
  )
})

it('updates the home Task role when the server accepts a retry with a different kind', async () => {
  await withPairedServer(
    async (paired) => {
      vi.mocked(paired.server.runtime.parts.launches.createTerminal).mockRejectedValueOnce(
        new Error('ENOSPC: no space left on device')
      )
      const failed = startedDispatch(
        await paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_role_before_retry'
        )
      )
      const failedTaskId = failed.taskId

      let kindBeforeServer: unknown
      paired.beforeServerStart(() => {
        kindBeforeServer = paired.home.db.tasks.getTask(failedTaskId)?.kind
      })
      const retried = await paired.startOnServer(
        { task: failedTaskId, retryOf: failed.dispatchId, kind: 'worker' },
        'req_role_retry_accepted'
      )
      expect(isStartReceipt(retried)).toBe(true)
      expect(kindBeforeServer).toBe('reviewer')
      expect(paired.home.db.tasks.getTask(failedTaskId)?.kind).toBe('worker')
      expect(paired.server.db.tasks.getTask(failedTaskId)?.kind).toBe('worker')
    },
    { capabilities: KIND_CAPABILITIES }
  )
})

it('recovers the accepted worker role from a recorded dispatch after a lost start', async () => {
  await withPairedServer(
    async (paired) => {
      const call = vi.mocked(paired.home.runtime.parts.orchestration.callOrchestrationWorkerServer)
      const answerCall = call.getMockImplementation()!
      let dropAnswer = true
      call.mockImplementation(async (...args) => {
        const answer = await answerCall(...args)
        if (dropAnswer && args[1] === 'orchestration.workerStart') {
          dropAnswer = false
          throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection closed.', {
            pairingStage: 'connect'
          })
        }
        return answer
      })
      await expect(
        paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_role_recovery'
        )
      ).rejects.toThrow()
      const taskId = String(Object(lastServerStartPayload(paired.home)).adoptTaskId)
      const serverDispatch = paired.server.db.dispatches.getDispatchContext(taskId)
      expect(serverDispatch).toBeDefined()
      expect(paired.server.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
      paired.home.db.tasks.setTaskKind(taskId, null)
      paired.server.db.db
        .prepare(
          `UPDATE mutation_receipts
           SET state = 'pending', receipt = ?
           WHERE method = 'orchestration.workerStart' AND state = 'completed'`
        )
        .run(
          JSON.stringify({
            accepted: { taskId, dispatchId: serverDispatch!.id, kind: 'reviewer' }
          })
        )

      await expect(
        paired.startOnServer(
          { spec: 'Review the redirect fix', agent: 'codex', kind: 'reviewer' },
          'req_role_recovery'
        )
      ).rejects.toMatchObject({
        code: 'operation_unknown',
        data: { dispatchId: serverDispatch!.id, kind: 'reviewer' }
      })
      expect(paired.home.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
      expect(getRemotePlacement(paired.home.db, taskId)).toMatchObject({
        state: 'accepted',
        dispatch_id: serverDispatch!.id
      })
      expect(paired.server.db.dispatches.getDispatchContext(taskId)?.id).toBe(serverDispatch!.id)
    },
    { capabilities: KIND_CAPABILITIES }
  )
})

it('starts an unmarked worker on a server that does not advertise worker roles', async () => {
  await withPairedServer(async (paired) => {
    const { taskId } = startedDispatch(
      await paired.startOnServer({ spec: 'Ship the schema fields', agent: 'codex' }, 'req_no_role')
    )
    expect(Object(lastServerStartPayload(paired.home))).not.toHaveProperty('kind')
    expect(paired.server.db.tasks.getTask(taskId)?.kind).toBeNull()
  })
})

it("starts a worker ordered without GitHub in no terminal, which has the server's sign-in", async () => {
  await withPairedServer(async (paired) => {
    const { home, server } = paired
    const order = { from: 'term_coord', on: 'server', worktree: 'id:repo::worktree' }
    const create = vi.mocked(server.runtime.parts.launches.createTerminal)
    await expect(
      startRemoteOwnedWorker(
        home.runtime,
        WorkerStartParams.parse({ ...order, spec: 'work there', agent: 'amp' }),
        { runtime: home.runtime },
        'req_without',
        { withoutGitHub: true }
      )
    ).rejects.toThrow("apart from the computer's own GitHub sign-in")
    expect(create).not.toHaveBeenCalled()
    await paired.startOnServer({ spec: 'a person ordered this', agent: 'codex' }, 'req_plain')
    expect(create).toHaveBeenCalledOnce()
  })
})

it('orders such a worker, and the workers under it, from no server too old to keep to it', async () => {
  await withPairedServer(async (paired) => {
    const { home, server } = paired
    const started = await paired.startOnServer({ spec: 'its helper', agent: 'codex' }, 'req_one')
    if (!isStartReceipt(started)) {
      throw new Error('expected a start receipt from the server')
    }
    const worker = server.db.workerDispatches.getWorkerDispatch(started.dispatchId)!
    vi.spyOn(home.db.dispatchDepth, 'liveDispatchOf').mockReturnValue(
      server.db.dispatches.getDispatchContextById(started.dispatchId)
    )
    vi.spyOn(home.db.workerDispatches, 'getWorkerDispatch').mockReturnValue({
      ...worker,
      start_options: JSON.stringify({ withoutGitHub: true })
    })
    await expect(
      gitHubOfRemoteStart(home.runtime, SERVER, 'term_coord', { orchestrationCaller: undefined })
    ).rejects.toThrow('Update Orca on server first')
  })
})
