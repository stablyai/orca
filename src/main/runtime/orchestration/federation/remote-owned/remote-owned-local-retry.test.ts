import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { AGENT_LAUNCH_ULTRACODE_RUNTIME_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { WorkerStartParams } from '../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { peerCoordinatorCaller } from '../../addressing/orchestration-caller-identity'
import { startWorker } from '../../../rpc/methods/orchestration/worker/worker-start-method'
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
import { settleRemoteAttemptHere } from '../../db/remote-owned/remote-placements'
import { getRemotePlacement } from '../../db/remote-owned/remote-placement-hold'
import type { RemoteOwnedWorkerState } from '../../../../../shared/orchestration/remote-owned-wire'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { OrchestrationError } from '../../orchestration-error'
import { startRemoteOwnedWorker } from './remote-owned-start'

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
  refuseNextStart: () => void
  /** Refuses every start that asks for a model, as a server that cannot run it does. */
  refuseModels: () => void
  /** Imports the server's queue in order, as the relay does, stopping before the first item
   *  `holdBack` names, as a page that ends there would. */
  deliver: (conversationId: string, holdBack?: (item: QueuedState) => boolean) => void
  /** Runs once the server has answered the next start, before that answer reaches this Orca. */
  beforeAnswer: (hook: (conversationId: string) => void) => void
  /** Answers the next start with this instead of starting anything on the server. */
  forgeNextAnswer: (answer: (sent: { adoptTaskId: string }) => unknown) => void
  /** Queue items the server sent that have not come home. */
  undelivered: (conversationId: string) => number
}

type QueuedState = Pick<RemoteOwnedWorkerState, 'dispatch' | 'task'>

async function withPairedServer(test: (paired: PairedServer) => Promise<void>): Promise<void> {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  try {
    vi.spyOn(home.runtime, 'ensureOrchestrationFederationRelay').mockImplementation(() => {})
    vi.spyOn(home.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(SERVER)
    let refuseNext = false
    let refusesModels = false
    let answerHook: ((conversationId: string) => void) | undefined
    let forged: ((sent: { adoptTaskId: string }) => unknown) | undefined
    vi.spyOn(home.runtime, 'callOrchestrationWorkerServer').mockImplementation(
      async (_env, method, payload, _timeout, meta) => {
        if (method === 'status.get') {
          return {
            runtimeId: 'rt_server',
            capabilities: [
              ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
              ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
              AGENT_LAUNCH_ULTRACODE_RUNTIME_CAPABILITY
            ]
          }
        }
        if (refuseNext) {
          refuseNext = false
          throw new OrchestrationError('invalid_argument', 'Refused.', { effectsApplied: false })
        }
        if (refusesModels && Object(payload).model) {
          throw new OrchestrationError('capability_unsupported', 'No such model here.', {
            effectsApplied: false
          })
        }
        if (forged) {
          const answer = forged(Object(payload))
          forged = undefined
          return answer
        }
        const caller = peerCoordinatorCaller(
          server.db.admitPeerRun({
            peerFingerprint: 'fp_home',
            peerRun: meta!.orchestrationPeerRun!
          })
        )
        const answer = await startWorker(
          WorkerStartParams.parse({ ...Object(payload), from: caller.address }),
          { runtime: server.runtime, orchestrationCaller: caller }
        )
        const hook = answerHook
        answerHook = undefined
        hook?.(meta!.orchestrationPeerRun!.conversationId)
        return answer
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
      for (const item of server.db.listPendingFederationRelay(conversationId, 'to_home')) {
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
      server.db.beginWorkerStop(dispatchId, 'epoch')
      server.db.settleWorkerStop(dispatchId)
      deliver(getRemoteDispatch(home.db, dispatchId)!.conversation_id)
    }

    await test({
      home,
      server,
      startOnServer,
      stopOnServer,
      refuseNextStart: () => {
        refuseNext = true
      },
      refuseModels: () => {
        refusesModels = true
      },
      deliver,
      beforeAnswer: (hook) => {
        answerHook = hook
      },
      forgeNextAnswer: (answer) => {
        forged = answer
      },
      undelivered: (conversationId) => {
        const imported = getRemoteRunLink(home.db, conversationId)!.last_imported_sequence
        return server.db
          .listPendingFederationRelay(conversationId, 'to_home')
          .filter((item) => item.sequence > imported).length
      }
    })
  } finally {
    home.db.close()
    server.db.close()
  }
}

async function withStoppedAttemptHere(
  test: (args: {
    home: WorkerReleaseFixture
    stopped: { taskId: string; dispatchId: string }
    retryOnServer: (requestId: string) => Promise<unknown>
    refuseNextStart: () => void
  }) => Promise<void>
): Promise<void> {
  await withPairedServer(async ({ home, startOnServer, refuseNextStart }) => {
    const stopped = await home.startWorker()
    home.db.beginWorkerStop(stopped.dispatchId, 'epoch')
    home.db.settleWorkerStop(stopped.dispatchId)
    expect(home.db.getTask(stopped.taskId)?.status).toBe('blocked')

    await test({
      home,
      stopped,
      retryOnServer: (requestId) =>
        startOnServer({ task: stopped.taskId, retryOf: stopped.dispatchId }, requestId),
      refuseNextStart
    })
  })
}

/** A Task started on the server whose attempt there was stopped. */
async function stoppedOnServer({
  startOnServer,
  stopOnServer
}: PairedServer): Promise<{ taskId: string; dispatchId: string }> {
  const started = await startOnServer({ spec: 'server first', agent: 'codex' }, 'req_s1')
  if (!isStartReceipt(started) || !('taskId' in started) || typeof started.taskId !== 'string') {
    throw new Error('expected a start receipt from the server')
  }
  stopOnServer(started.dispatchId)
  return { taskId: started.taskId, dispatchId: started.dispatchId }
}

function lastServerStartPayload(home: WorkerReleaseFixture): unknown {
  return vi
    .mocked(home.runtime.callOrchestrationWorkerServer)
    .mock.calls.findLast(([, method]) => method === 'orchestration.workerStart')?.[2]
}

it('retries a stopped attempt that ran here onto a server that owns its workers', async () => {
  await withStoppedAttemptHere(async ({ home, stopped, retryOnServer, refuseNextStart }) => {
    // A refusal there leaves the attempt here as the Task's latest, so it can be retried again.
    refuseNextStart()
    await expect(retryOnServer('req_refused')).rejects.toThrow('Refused.')
    expect(home.db.getTask(stopped.taskId)?.status).toBe('blocked')
    const retried = await retryOnServer('req_retry_on_server')

    expect(retried).toMatchObject({ state: 'ready', taskId: stopped.taskId })
    expect(retried).not.toHaveProperty('forQuestion')
    expect(home.db.getTask(stopped.taskId)?.status).toBe('dispatched')
  })
})

it('retries here-only choices on a server that refuses their model without any of them', async () => {
  await withPairedServer(async ({ home, startOnServer, refuseModels }) => {
    const task = home.db.createTask({ spec: 'needs a model', runId: home.activeRunId }).id
    const choices = { agent: 'claude', model: 'opus', effort: 'max', ultracode: true }
    const here = await home.call('orchestration.workerStart', {
      task,
      from: 'term_coord',
      ...choices
    })
    if (!isStartReceipt(here)) {
      throw new Error('expected a start receipt here')
    }
    home.db.beginWorkerStop(here.dispatchId, 'epoch')
    home.db.settleWorkerStop(here.dispatchId)
    refuseModels()

    const retried = await startOnServer({ task, retryOf: here.dispatchId }, 'req_other_model')
    expect(retried).toMatchObject({
      state: 'ready',
      launch: { requested: { agent: 'claude', model: null, effort: null } },
      warning: expect.stringContaining('No such model here.')
    })
    expect(retried).not.toHaveProperty('launch.requested.ultracode')
  })
})

it("keeps a bot item's attempt on this computer instead of moving its retry to a server", async () => {
  await withStoppedAttemptHere(async ({ home, stopped, retryOnServer }) => {
    home.db.db
      .prepare('UPDATE dispatch_contexts SET origin_ref = ? WHERE id = ?')
      .run('item_1', stopped.dispatchId)

    await expect(retryOnServer('req_item')).rejects.toThrow("its retry can't use --on")
    expect(home.runtime.callOrchestrationWorkerServer).not.toHaveBeenCalled()
    expect(home.db.getTask(stopped.taskId)?.status).toBe('blocked')
  })
})

it('says the question the attempt here was for is not linked to its retry on a server', async () => {
  await withStoppedAttemptHere(async ({ home, stopped, retryOnServer }) => {
    home.db.db
      .prepare('UPDATE dispatch_contexts SET for_message_id = ? WHERE id = ?')
      .run('msg_question', stopped.dispatchId)

    expect(await retryOnServer('req_question')).toMatchObject({
      state: 'ready',
      forQuestion: {
        question: 'msg_question',
        linked: false,
        why: "a worker on a paired computer can't be linked to a question"
      }
    })
  })
})

it('retries an attempt on the server by naming it there, without a spec', async () => {
  await withPairedServer(async (paired) => {
    const s1 = await stoppedOnServer(paired)
    expect(paired.home.db.getTask(s1.taskId)?.status).toBe('blocked')

    const retried = await paired.startOnServer(
      { task: s1.taskId, retryOf: s1.dispatchId },
      'req_retry_s1'
    )

    const sent = lastServerStartPayload(paired.home)
    expect(sent).toMatchObject({ retryOf: s1.dispatchId, task: s1.taskId, adoptTaskId: s1.taskId })
    expect(sent).not.toHaveProperty('spec')
    expect(retried).toMatchObject({ state: 'ready', taskId: s1.taskId })
  })
})

it('moves a retry back to the server after a server attempt and a stopped retry here', async () => {
  await withPairedServer(async (paired) => {
    const { home, server } = paired
    const s1 = await stoppedOnServer(paired)
    const d2 = await home.call('orchestration.workerStart', {
      task: s1.taskId,
      from: 'term_coord',
      worktree: 'current',
      retryOf: s1.dispatchId
    })
    if (!isStartReceipt(d2)) {
      throw new Error('expected a start receipt here')
    }
    home.db.beginWorkerStop(d2.dispatchId, 'epoch')
    home.db.settleWorkerStop(d2.dispatchId)
    expect(home.db.getTask(s1.taskId)?.status).toBe('blocked')
    // The server still holds the adopted Task from its own stopped attempt.
    expect(server.db.getTask(s1.taskId)?.status).toBe('blocked')

    const retried = await paired.startOnServer(
      { task: s1.taskId, retryOf: d2.dispatchId },
      'req_retry_d2'
    )

    const sent = lastServerStartPayload(home)
    expect(sent).toMatchObject({ spec: 'server first', adoptTaskId: s1.taskId })
    expect(sent).not.toHaveProperty('retryOf')
    expect(retried).toMatchObject({ state: 'ready', taskId: s1.taskId })
    expect(home.db.getTask(s1.taskId)?.status).toBe('dispatched')
    expect(server.db.getDispatchContext(s1.taskId)?.id).not.toBe(s1.dispatchId)
  })
})

/** A start the server answers as failed: its worker's terminal could not be created in the existing workspace there. */
async function failOnServer(
  { server, startOnServer }: PairedServer,
  requestId: string
): Promise<{ taskId: string; dispatchId: string }> {
  vi.mocked(server.runtime.createTerminal).mockRejectedValueOnce(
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
  expect(home.db.getTask(failed.taskId)).toMatchObject({
    status: 'failed',
    result: expect.stringContaining('ENOSPC')
  })
  expect(getRemotePlacement(home.db, failed.taskId)).toMatchObject({
    state: 'accepted',
    dispatch_id: failed.dispatchId
  })
}

it("settles the Task here from a server's failed-start answer, so the same Task can be retried", async () => {
  await withPairedServer(async (paired) => {
    // The server's queue never comes home: only its answer to the start settles anything here.
    const failed = await failOnServer(paired, 'req_fail')
    expectSettledFailed(paired.home, failed)

    const retried = await paired.startOnServer(
      { task: failed.taskId, retryOf: failed.dispatchId },
      'req_retry_failed'
    )
    expect(retried).toMatchObject({ state: 'ready', taskId: failed.taskId })
    expect(paired.home.db.getTask(failed.taskId)?.status).toBe('dispatched')
  })
})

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
    expect(home.db.getTask(failed.taskId)).toMatchObject({ status: 'dispatched', result: null })
    expect(getRemotePlacement(home.db, failed.taskId)).toMatchObject({
      state: 'accepted',
      dispatch_id: retried.dispatchId
    })

    // The rest of the page comes home, and the Task still waits on its retry.
    paired.deliver(conversationId)
    expect(getRemoteDispatch(home.db, failed.dispatchId)).toMatchObject({
      worker_state: 'failed'
    })
    expect(home.db.getTask(failed.taskId)?.status).toBe('dispatched')
    expect(getRemoteDispatch(home.db, retried.dispatchId)).toMatchObject({ worker_state: 'ready' })
  })
})

it("settles the Task from a failed-start answer when a page brought the Dispatch's failure but not the Task's", async () => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    paired.beforeAnswer((conversationId) => {
      // The page ends before the server's Task item: the Dispatch failed here, its Task did not.
      paired.deliver(conversationId, ({ task }) => task.status === 'failed')
      const [record] = listRemoteDispatches(home.db, { limit: 1 })
      expect(record).toMatchObject({ conversation_id: conversationId, worker_state: 'failed' })
      expect(home.db.getTask(record.task_id)?.status).toBe('dispatched')
    })
    const failed = await failOnServer(paired, 'req_fail')
    expectSettledFailed(home, failed)

    const retried = await paired.startOnServer(
      { task: failed.taskId, retryOf: failed.dispatchId },
      'req_retry_failed'
    )
    expect(retried).toMatchObject({ state: 'ready', taskId: failed.taskId })

    // The rest of the queue then changes nothing: the Task waits on its retry.
    paired.deliver(getRemoteDispatch(home.db, failed.dispatchId)!.conversation_id)
    expect(home.db.getTask(failed.taskId)?.status).toBe('dispatched')
  })
})

const SETTLED_HERE: Record<string, (home: WorkerReleaseFixture, dispatchId: string) => void> = {
  'settled here by an abandon the server did not answer': (home, dispatchId) =>
    settleRemoteAttemptHere(home.db, dispatchId, 'abandoned'),
  'settled here by a stop the server did not answer': (home, dispatchId) =>
    settleRemoteAttemptHere(home.db, dispatchId, 'stopped')
}

it.each(Object.keys(SETTLED_HERE))(
  'leaves a Task %s when the failed-start answer comes home after it',
  async (how) => {
    await withPairedServer(async (paired) => {
      const { home } = paired
      paired.beforeAnswer((conversationId) => {
        paired.deliver(conversationId, ({ task }) => task.status === 'failed')
        const [record] = listRemoteDispatches(home.db, { limit: 1 })
        expect(record).toMatchObject({ conversation_id: conversationId, worker_state: 'failed' })
        SETTLED_HERE[how]!(home, record.dispatch_id)
      })
      const failed = await failOnServer(paired, 'req_fail')

      expect(getRemoteDispatch(home.db, failed.dispatchId)).toMatchObject({
        worker_state: 'failed'
      })
      expect(home.db.getTask(failed.taskId)?.status).toBe('blocked')
    })
  }
)

it('cannot block a Task here while its start is pending, so an answer before any queue item settles it', async () => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    paired.beforeAnswer(() => {
      // The server answered, nothing from its queue has come home, and the reservation holds the Task.
      expect(listRemoteDispatches(home.db, { limit: 1 })).toEqual([])
      const taskId = Object(lastServerStartPayload(home)).adoptTaskId
      expect(home.db.getTask(taskId)?.status).toBe('dispatched')
      expect(() => home.db.updateTaskStatus(taskId, 'blocked')).toThrow(
        expect.objectContaining({ code: 'task_not_startable' })
      )
    })
    const failed = await failOnServer(paired, 'req_fail')

    expectSettledFailed(home, failed)
  })
})

it("keeps a coordinator's later block of a Task its failed-start answer settled when the server's queue comes home", async () => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    const failed = await failOnServer(paired, 'req_fail')
    expectSettledFailed(home, failed)
    home.db.updateTaskStatus(failed.taskId, 'blocked', 'waiting for disk space there')

    const conversationId = getRemoteDispatch(home.db, failed.dispatchId)!.conversation_id
    paired.deliver(conversationId)

    expect(paired.undelivered(conversationId)).toBe(0)
    expect(home.db.getTask(failed.taskId)).toMatchObject({
      status: 'blocked',
      result: 'waiting for disk space there'
    })
    expect(getRemoteDispatch(home.db, failed.dispatchId)).toMatchObject({ worker_state: 'failed' })
  })
})

it("rolls back a failed-start answer's whole record when its Task settlement fails", async () => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    vi.spyOn(home.db, 'settleRemoteAttemptResult').mockImplementation(() => {
      throw new Error('disk I/O error')
    })

    await expect(failOnServer(paired, 'req_fail')).rejects.toThrow('disk I/O error')

    const taskId = Object(lastServerStartPayload(home)).adoptTaskId
    expect(listRemoteDispatches(home.db, { limit: 1 })).toEqual([])
    expect(getRemotePlacement(home.db, taskId)).toMatchObject({
      state: 'reserved',
      dispatch_id: null
    })
    expect(home.db.getTask(taskId)).toMatchObject({ status: 'dispatched', result: null })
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

      vi.mocked(home.runtime.resolveOrchestrationWorkerServer).mockImplementation(async (name) =>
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
      expect(home.db.getTask(unrelated)?.status).toBe('dispatched')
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
      expect(home.db.getTask(live.taskId)?.status).toBe('dispatched')
    })
  }
)

it.each([
  ['another Task', { taskId: 'task_000000000000' }],
  ['another Run there', { run: { id: 'run_other' } }]
])('treats a start answer for %s as confirming nothing', async (_, mismatch) => {
  await withPairedServer(async (paired) => {
    const { home } = paired
    // A first start records the server's Run for this one.
    await paired.startOnServer({ spec: 'first', agent: 'codex' }, 'req_first')
    paired.forgeNextAnswer((sent) => ({
      dispatchId: 'dispatch_forged',
      taskId: sent.adoptTaskId,
      state: 'failed',
      failedStage: 'terminal',
      ...mismatch
    }))

    await expect(
      paired.startOnServer({ spec: 'second', agent: 'codex' }, 'req_second')
    ).rejects.toThrow('its answer confirms nothing here')

    const taskId = Object(lastServerStartPayload(home)).adoptTaskId
    expect(getRemoteDispatch(home.db, 'dispatch_forged')).toBeUndefined()
    expect(getRemotePlacement(home.db, taskId)).toMatchObject({ state: 'reserved' })
    expect(home.db.getTask(taskId)?.status).toBe('dispatched')
  })
})

it.each([
  ['a null error', { failedStage: 'terminal', lastError: null }, ''],
  ['a structured error', { failedStage: 'terminal', lastError: { message: 'x' } }, ''],
  [
    'an error with terminal controls',
    { failedStage: 'terminal', lastError: `\u001b[31mno space\u001b[0m\n${'x'.repeat(5_000)}` },
    `no space\n${'x'.repeat(3_991)}`
  ],
  ['an empty stage', { failedStage: ' ', lastError: 'maybe' }, undefined],
  ['a null stage', { failedStage: null, lastError: 'maybe' }, undefined]
])(
  "keeps a start answer's Dispatch whatever its diagnostics, settling only a named failed stage: %s",
  async (_, diagnostics, result) => {
    await withPairedServer(async (paired) => {
      const { home } = paired
      paired.forgeNextAnswer((sent) => ({
        dispatchId: 'dispatch_answered',
        taskId: sent.adoptTaskId,
        state: 'failed',
        ...diagnostics
      }))

      await paired.startOnServer({ spec: 'answered', agent: 'codex' }, 'req_answered')

      const taskId = Object(lastServerStartPayload(home)).adoptTaskId
      expect(getRemotePlacement(home.db, taskId)).toMatchObject({
        state: 'accepted',
        dispatch_id: 'dispatch_answered'
      })
      expect(getRemoteDispatch(home.db, 'dispatch_answered')).toMatchObject(
        result === undefined
          ? { status: 'pending', worker_state: null }
          : { status: 'failed', worker_state: 'failed', last_failure: result }
      )
      expect(home.db.getTask(taskId)).toMatchObject(
        result === undefined ? { status: 'dispatched' } : { status: 'failed', result }
      )
    })
  }
)

it('refuses local and server retries after a paired-server attempt hits circuit_broken', async () => {
  await withPairedServer(async ({ home, server, startOnServer, deliver }) => {
    const startAndFail = async (
      params: Record<string, unknown>,
      requestId: string,
      error: string,
      syncQueue: boolean
    ) => {
      vi.mocked(server.runtime.createTerminal).mockRejectedValueOnce(new Error(error))
      const started = await startOnServer({ agent: 'codex', ...params }, requestId)
      if (
        !isStartReceipt(started) ||
        !('taskId' in started) ||
        typeof started.taskId !== 'string'
      ) {
        throw new Error('expected a start receipt from the server')
      }
      const conversationId = getRemoteDispatch(home.db, started.dispatchId)!.conversation_id
      if (syncQueue) {
        deliver(conversationId)
      }
      return { taskId: started.taskId, dispatchId: started.dispatchId, conversationId }
    }

    const first = await startAndFail({ spec: 'circuit breaker test' }, 'req_cb_1', 'boom 1', true)
    const second = await startAndFail(
      { task: first.taskId, retryOf: first.dispatchId },
      'req_cb_2',
      'boom 2',
      true
    )
    // Skip delivering the third queue item so the failed-start answer itself must carry circuit_broken.
    const third = await startAndFail(
      { task: first.taskId, retryOf: second.dispatchId },
      'req_cb_3',
      'boom 3',
      false
    )

    expect(getRemoteDispatch(home.db, third.dispatchId)).toMatchObject({
      status: 'circuit_broken',
      worker_state: 'failed',
      last_failure: expect.stringContaining('boom 3')
    })
    expect(home.db.getTask(first.taskId)?.status).toBe('failed')

    const expectedRefusal = {
      code: 'task_not_startable',
      data: expect.objectContaining({
        taskId: first.taskId,
        retryOf: third.dispatchId,
        failureCount: 3
      })
    }
    await expect(
      startWorker(
        WorkerStartParams.parse({
          from: 'term_coord',
          task: first.taskId,
          retryOf: third.dispatchId,
          worktree: 'id:repo::worktree',
          agent: 'codex'
        }),
        { runtime: home.runtime }
      )
    ).rejects.toMatchObject(expectedRefusal)
    await expect(
      startOnServer({ task: first.taskId, retryOf: third.dispatchId }, 'req_cb_4')
    ).rejects.toMatchObject(expectedRefusal)

    // Queue delivery and even a subsequent server-side removal must keep circuit_broken intact.
    deliver(third.conversationId)
    const link = getRemoteRunLink(home.db, third.conversationId)!
    importRemoteOwnedItem(home.db, remoteServerPin(SERVER), {
      conversationId: third.conversationId,
      sequence: link.last_imported_sequence + 1,
      messageId: 'msg_removed_cb',
      kind: 'worker_state',
      payload: JSON.stringify({
        v: 1,
        id: 'msg_removed_cb',
        homeRunId: link.run_id,
        peerRunId: link.peer_run_id!,
        dispatch: {
          id: third.dispatchId,
          taskId: first.taskId,
          status: 'failed',
          workerState: 'abandoned',
          lastFailure: 'server reset',
          agent: 'codex'
        },
        task: { status: 'failed', result: 'server reset' },
        correctedUnobservedPrompt: false,
        removed: { reason: 'server reset' }
      })
    })
    expect(getRemoteDispatch(home.db, third.dispatchId)?.status).toBe('circuit_broken')
    await expect(
      startWorker(
        WorkerStartParams.parse({
          from: 'term_coord',
          task: first.taskId,
          retryOf: third.dispatchId,
          worktree: 'id:repo::worktree',
          agent: 'codex'
        }),
        { runtime: home.runtime }
      )
    ).rejects.toMatchObject(expectedRefusal)
  })
})
