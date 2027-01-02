import { afterEach, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_VERSION,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  isStartReceipt,
  type WorkerReleaseFixture
} from '../../../rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import {
  closeRemoteRunLink,
  getRemoteRunLink,
  remoteServerPin
} from '../../db/remote-owned/remote-run-links'
import {
  ABANDONED_HERE,
  STOPPED_HERE,
  getRemoteDispatch,
  recordRemoteDispatchState
} from '../../db/remote-owned/remote-dispatch-records'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement,
  settleRemoteAttemptHere
} from '../../db/remote-owned/remote-placements'
import { getRemotePlacement } from '../../db/remote-owned/remote-placement-hold'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import * as workerStartCard from '../../workers/launch/worker-start-card'
import { callRemoteOwnedServer } from './remote-owned-calls'

afterEach(() => vi.restoreAllMocks())

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

const OTHER_SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_other',
  name: 'other',
  peerFingerprint: 'fp_other',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

const SERVER_CAPABILITIES = [
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
]

type CapturedStartCard = {
  ready: boolean
  dispatchId: string
  taskId: string
  workerAddress: string
  task: string
}

type PairedHarness = {
  home: WorkerReleaseFixture
  server: WorkerReleaseFixture
  homeRpc: (
    method: string,
    params: Record<string, unknown>,
    requestId?: string
  ) => Promise<{ ok: boolean; result?: unknown; error?: { code: string; message: string } }>
  serverShow: (dispatchId: string) => Promise<Record<string, unknown>>
  finishOnServer: (
    dispatchId: string,
    outcome: 'succeeded' | 'failed',
    subject: string,
    body: string
  ) => string
  deliver: (conversationId: string) => void
  serverStartCalls: () => number
  startCards: () => readonly CapturedStartCard[]
  /** Runs the next server workerStart, then drops its reply and refuses the immediate resend so home keeps the reservation. */
  dropNextServerStartReply: () => void
}

async function withPairedServers(test: (paired: PairedHarness) => Promise<void>): Promise<void> {
  const home = createWorkerReleaseFixture()
  const server = createWorkerReleaseFixture()
  try {
    for (const fixture of [home, server]) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read during inherited retry launch preflight.
      vi.spyOn(fixture.runtime.parts.host, 'requireStore').mockReturnValue({
        getSettings: () => ({ agentCmdOverrides: {} })
      } as never)
    }
    vi.spyOn(
      home.runtime.parts.orchestration,
      'ensureOrchestrationFederationRelay'
    ).mockImplementation(() => {})
    vi.spyOn(
      home.runtime.parts.orchestration,
      'resolveOrchestrationWorkerServer'
    ).mockImplementation(async (selector) => {
      if (selector === SERVER.name || selector === SERVER.environmentId) {
        return SERVER
      }
      if (selector === OTHER_SERVER.name || selector === OTHER_SERVER.environmentId) {
        return OTHER_SERVER
      }
      throw new OrchestrationError('invalid_argument', `Unknown server ${selector}`)
    })

    const homeDispatcher = new RpcDispatcher({
      runtime: home.runtime,
      methods: ORCHESTRATION_METHODS
    })
    const serverDispatcher = new RpcDispatcher({
      runtime: server.runtime,
      methods: ORCHESTRATION_METHODS
    })

    const cards: CapturedStartCard[] = []
    const realPrepareStartCard = workerStartCard.prepareWorkerStartCard
    vi.spyOn(workerStartCard, 'prepareWorkerStartCard').mockImplementation(
      async (runtime, caller) => {
        const publish = await realPrepareStartCard(runtime, caller)
        return (started) => {
          cards.push({
            ready: started.ready,
            dispatchId: started.dispatchId,
            taskId: started.taskId,
            workerAddress: started.workerAddress,
            task: started.task
          })
          publish(started)
        }
      }
    )

    let serverStartCount = 0
    let lostReplyPhase: 'idle' | 'drop-reply' | 'refuse-resend' = 'idle'
    vi.spyOn(home.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
      async (envId, method, payload, _timeout, meta) => {
        if (method === 'status.get') {
          return { runtimeId: `rt_${envId}`, capabilities: SERVER_CAPABILITIES }
        }
        if (envId !== SERVER.environmentId) {
          throw new Error(`Unexpected call to ${envId}: ${method}`)
        }
        if (method === 'orchestration.workerStart') {
          if (lostReplyPhase === 'refuse-resend') {
            lostReplyPhase = 'idle'
            throw new RemoteRuntimeClientError('unauthorized', 'Reconnect required.', {
              pairingStage: 'runtime'
            })
          }
          serverStartCount += 1
        }
        const response = await serverDispatcher.dispatch(
          {
            id: `fwd_${method}_${serverStartCount}`,
            authToken: 'fixture',
            method,
            params: payload,
            orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
            ...(meta?.orchestrationRequestId
              ? { orchestrationRequestId: meta.orchestrationRequestId }
              : {}),
            ...(meta?.orchestrationPeerRun
              ? { orchestrationPeerRun: meta.orchestrationPeerRun }
              : {})
          },
          {
            clientKind: 'runtime',
            pairedDeviceId: 'home-device',
            authenticatedCallerFingerprint: 'fp_home'
          }
        )
        if (!response.ok) {
          throw new OrchestrationError(
            response.error.code,
            response.error.message,
            response.error.data
          )
        }
        if (method === 'orchestration.workerStart' && lostReplyPhase === 'drop-reply') {
          lostReplyPhase = 'refuse-resend'
          throw new RemoteRuntimeClientError('remote_runtime_unavailable', 'Reply lost.', {
            pairingStage: 'runtime'
          })
        }
        return response.result
      }
    )

    let reqSeq = 0
    const homeRpc: PairedHarness['homeRpc'] = async (method, params, requestId) => {
      reqSeq += 1
      return homeDispatcher.dispatch({
        id: `home_${reqSeq}`,
        authToken: 'fixture',
        method,
        params,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        ...(requestId ? { orchestrationRequestId: requestId } : {})
      })
    }

    const serverShow = async (dispatchId: string) => {
      const res = await serverDispatcher.dispatch({
        id: `show_${dispatchId}`,
        authToken: 'fixture',
        method: 'orchestration.workerShow',
        params: { dispatch: dispatchId },
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      })
      expect(res.ok).toBe(true)
      return Object(res.ok ? res.result : {})
    }

    const finishOnServer: PairedHarness['finishOnServer'] = (
      dispatchId,
      outcome,
      subject,
      body
    ) => {
      const dispatch = server.db.dispatches.getDispatchContextById(dispatchId)
      if (!dispatch) {
        throw new Error(`Missing server dispatch ${dispatchId}`)
      }
      const message = server.db.messages.insertMessage({
        from: dispatch.assignee_handle ?? 'term_worker',
        senderPaneKey: dispatch.assignee_pane_key ?? undefined,
        to: `run:${dispatch.run_id}`,
        subject,
        body,
        type: 'worker_done',
        payload: JSON.stringify({
          taskId: dispatch.task_id,
          dispatchId: dispatch.id,
          outcome
        }),
        runId: dispatch.run_id,
        senderDispatchId: dispatch.id
      })
      const reconciled = reconcileLifecycleMessage(server.db, message)
      expect(reconciled).toMatchObject({
        action: outcome === 'succeeded' ? 'completed' : 'failed',
        taskId: dispatch.task_id,
        dispatchId: dispatch.id
      })
      return message.id
    }

    const deliver = (conversationId: string) => {
      const imported = getRemoteRunLink(home.db, conversationId)!.last_imported_sequence
      for (const item of server.db.relayAcks.listPendingFederationRelay(
        conversationId,
        'to_home'
      )) {
        if (item.sequence <= imported) {
          continue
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

    await test({
      home,
      server,
      homeRpc,
      serverShow,
      finishOnServer,
      deliver,
      serverStartCalls: () => serverStartCount,
      startCards: () => cards,
      dropNextServerStartReply: () => {
        lostReplyPhase = 'drop-reply'
      }
    })
  } finally {
    home.db.close()
    server.db.close()
  }
}

async function startInitialWorker({ homeRpc }: PairedHarness) {
  const initialRes = await homeRpc(
    'orchestration.workerStart',
    {
      from: 'term_coord',
      on: 'server',
      worktree: 'id:repo::worktree',
      agent: 'codex',
      model: 'gpt-5.3-codex',
      effort: 'medium',
      spec: 'Initial task on paired server'
    },
    'req_initial'
  )
  expect(initialRes).toMatchObject({ ok: true })
  const initial = initialRes.result
  if (!isStartReceipt(initial) || !('taskId' in initial) || typeof initial.taskId !== 'string') {
    throw new Error('expected initial start receipt')
  }
  expect(initial.state).toBe('ready')
  return { taskId: initial.taskId, dispatchId: initial.dispatchId }
}

async function setupReadyFollowUp(paired: PairedHarness) {
  const { home, homeRpc, finishOnServer, deliver } = paired
  const initial = await startInitialWorker(paired)
  const keepInitial = await homeRpc(
    'orchestration.workerRetain',
    { dispatch: initial.dispatchId },
    'req_keep_initial'
  )
  expect(keepInitial).toMatchObject({ ok: true })

  const conversationId = getRemoteDispatch(home.db, initial.dispatchId)!.conversation_id
  deliver(conversationId)
  finishOnServer(initial.dispatchId, 'succeeded', 'Initial done', 'Initial report')
  deliver(conversationId)

  const followUp1Res = await homeRpc(
    'orchestration.send',
    {
      from: 'term_coord',
      to: `dispatch:${initial.dispatchId}`,
      subject: 'Follow-up 1',
      body: 'Do first follow-up'
    },
    'req_fu1'
  )
  expect(followUp1Res).toMatchObject({ ok: true })
  const followUp1 = Object(followUp1Res.result)
  expect(followUp1).toMatchObject({ state: 'ready', followUpOf: initial.dispatchId })
  deliver(conversationId)
  return {
    conversationId,
    initial,
    followUp1: { taskId: String(followUp1.taskId), dispatchId: String(followUp1.dispatchId) }
  }
}

async function setupFailedFollowUp(paired: PairedHarness) {
  const { home, server, homeRpc, finishOnServer, deliver } = paired
  const { conversationId, initial, followUp1 } = await setupReadyFollowUp(paired)
  finishOnServer(followUp1.dispatchId, 'succeeded', 'Follow-up 1 done', 'Follow-up 1 report')
  deliver(conversationId)

  // 3. Second follow-up fails and settles on both sides.
  const followUp2Res = await homeRpc(
    'orchestration.send',
    {
      from: 'term_coord',
      to: `dispatch:${followUp1.dispatchId}`,
      subject: 'Follow-up 2',
      body: 'Do second follow-up that fails'
    },
    'req_fu2'
  )
  expect(followUp2Res).toMatchObject({ ok: true })
  const followUp2 = Object(followUp2Res.result)
  expect(followUp2).toMatchObject({ state: 'ready', followUpOf: followUp1.dispatchId })
  deliver(conversationId)
  finishOnServer(followUp2.dispatchId, 'failed', 'Follow-up 2 failed', 'Transient error')
  deliver(conversationId)

  const serverRunId = server.db.dispatches.getDispatchContextById(followUp2.dispatchId)!.run_id
  return {
    conversationId,
    homeRunId: home.activeRunId,
    serverRunId,
    initial,
    followUp1,
    followUp2: { taskId: String(followUp2.taskId), dispatchId: String(followUp2.dispatchId) }
  }
}

it.each(['first follow-up', 'retry'])(
  'retries a server-only %s before the acknowledged abandon arrives by relay',
  async (attempt) => {
    await withPairedServers(async (paired) => {
      const { home, server, homeRpc, finishOnServer, deliver } = paired
      const { conversationId, followUp1 } = await setupReadyFollowUp(paired)
      const { taskId } = followUp1
      let dispatchId = followUp1.dispatchId
      if (attempt === 'retry') {
        finishOnServer(dispatchId, 'failed', 'Failed', 'Transient error')
        deliver(conversationId)
        const retry = await homeRpc(
          'orchestration.workerStart',
          { from: 'term_coord', on: 'server', task: taskId, retryOf: dispatchId, agent: 'codex' },
          'req_retry'
        )
        expect(retry).toMatchObject({ ok: true, result: { state: 'ready', taskId } })
        if (!isStartReceipt(retry.result)) {
          throw new Error('expected retry start receipt')
        }
        dispatchId = retry.result.dispatchId
        deliver(conversationId)
        expect(getRemotePlacement(home.db, taskId)).toMatchObject({
          state: 'accepted',
          dispatch_id: dispatchId
        })
      } else {
        expect(getRemotePlacement(home.db, taskId)).toBeUndefined()
      }
      expect(home.db.tasks.getTask(taskId)).toBeUndefined()
      expect(getRemoteDispatch(home.db, dispatchId)?.worker_state).toBe('ready')
      const link = getRemoteRunLink(home.db, conversationId)!
      const reserve = () =>
        reserveRemotePlacement(home.db, {
          link,
          taskId,
          retryOf: dispatchId,
          remoteOnlyRetry: true,
          requestKey: 'next',
          creator: { kind: 'system' }
        })
      expect(reserve).toThrow(expect.objectContaining({ code: 'task_not_startable' }))
      const answer = await homeRpc(
        'orchestration.workerAbandon',
        { dispatch: dispatchId },
        'req_abandon'
      )
      expect(answer).toMatchObject({ ok: true, result: { dispatchId, state: 'abandoned' } })
      expect(server.db.tasks.getTask(taskId)?.status).toBe('blocked')
      expect(reserve().placement).toMatchObject({ state: 'reserved', dispatch_id: dispatchId })
      expect(getRemoteDispatch(home.db, dispatchId)).toMatchObject({
        status: 'failed',
        worker_state: 'abandoned',
        task_settled_here: ABANDONED_HERE
      })
      expect(getRemoteRunLink(home.db, conversationId)?.last_imported_sequence).toBe(
        link.last_imported_sequence
      )
    })
  }
)

it.each(['answered', 'unanswered'])(
  'settles an %s abandon when the terminal worker arrives before its Task',
  async (reply) => {
    await withPairedServers(async (paired) => {
      const { db } = paired.home
      const { taskId, dispatchId } = await startInitialWorker(paired)
      const terminal = recordRemoteDispatchState(db, dispatchId, {
        status: 'failed',
        worker_state: 'stopped',
        last_failure: 'stopped',
        agent: 'codex'
      })
      expect(db.tasks.getTask(taskId)?.status).toBe('dispatched')
      const answered = reply === 'answered'
      expect(
        settleRemoteAttemptHere(
          db,
          dispatchId,
          answered ? { endedThere: 'abandoned' } : 'abandoned'
        )
      ).toBe(true)
      expect(db.tasks.getTask(taskId)?.status).toBe('blocked')
      expect(getRemoteDispatch(db, dispatchId)).toEqual({
        ...terminal,
        task_settled_here: answered ? 0 : ABANDONED_HERE
      })
    })
  }
)

it('rejects a stale server-only retry before reserving and lets the latest attempt retry', async () => {
  await withPairedServers(async (paired) => {
    const { home, homeRpc, finishOnServer, deliver } = paired
    const { conversationId, followUp1 } = await setupReadyFollowUp(paired)
    const { taskId, dispatchId } = followUp1
    finishOnServer(dispatchId, 'failed', 'First failure', 'Transient error')
    deliver(conversationId)
    const second = await callRemoteOwnedServer(
      home.runtime,
      getRemoteRunLink(home.db, conversationId)!,
      {
        method: 'orchestration.workerStart',
        params: {
          task: taskId,
          retryOf: dispatchId,
          adoptTaskId: taskId,
          agent: 'codex',
          worktree: 'id:repo::worktree'
        },
        requestId: 'server_retry',
        timeoutMs: 10000,
        whileLink: ['open']
      }
    )
    if (!isStartReceipt(second)) {
      throw new Error('expected server retry start receipt')
    }
    finishOnServer(second.dispatchId, 'failed', 'Second failure', 'Still failing')
    deliver(conversationId)
    expect(getRemoteDispatch(home.db, dispatchId)?.worker_state).toBe('failed')
    expect(getRemoteDispatch(home.db, second.dispatchId)?.worker_state).toBe('failed')
    expect(getRemotePlacement(home.db, taskId)).toBeUndefined()

    const retry = (retryOf: string) =>
      homeRpc(
        'orchestration.workerStart',
        { from: 'term_coord', on: 'server', task: taskId, retryOf, agent: 'codex' },
        `retry_${retryOf}`
      )
    await expect(retry(dispatchId)).resolves.toMatchObject({
      ok: false,
      error: { code: 'task_not_startable', message: expect.stringContaining(second.dispatchId) }
    })
    expect(getRemotePlacement(home.db, taskId)).toBeUndefined()
    await expect(retry(second.dispatchId)).resolves.toMatchObject({
      ok: true,
      result: { state: 'ready', taskId }
    })
  })
})

it('only settles the latest server-only attempt even without a placement', async () => {
  await withPairedServers(async (paired) => {
    const { db } = paired.home
    const { conversationId, followUp1 } = await setupReadyFollowUp(paired)
    const link = getRemoteRunLink(db, conversationId)!
    const { taskId, dispatchId } = followUp1
    adoptRemoteAttempt(db, link, { taskId, dispatchId: 'newer' })
    expect(settleRemoteAttemptHere(db, dispatchId, { endedThere: 'abandoned' })).toBe(false)
    expect(getRemoteDispatch(db, dispatchId)?.worker_state).toBe('ready')
    expect(settleRemoteAttemptHere(db, 'newer', { endedThere: 'stopped' })).toBe(true)
    expect(settleRemoteAttemptHere(db, 'newer', 'abandoned')).toBe(false)
    expect(getRemoteDispatch(db, 'newer')).toMatchObject({
      worker_state: 'stopped',
      task_settled_here: STOPPED_HERE
    })
  })
})

it('ignores late settlement after a retry takes over or a pairing closes', async () => {
  await withPairedServers(async (paired) => {
    const { db } = paired.home
    const { conversationId, followUp1, initial } = await setupReadyFollowUp(paired)
    const { taskId, dispatchId } = followUp1
    expect(settleRemoteAttemptHere(db, initial.dispatchId, { endedThere: 'abandoned' })).toBe(false)
    expect(getRemoteDispatch(db, initial.dispatchId)?.worker_state).toBe('succeeded')
    expect(settleRemoteAttemptHere(db, dispatchId, 'stopped')).toBe(true)
    expect(getRemoteDispatch(db, dispatchId)?.task_settled_here).toBe(STOPPED_HERE)
    expect(settleRemoteAttemptHere(db, dispatchId, 'abandoned')).toBe(true)
    settleRemoteAttemptHere(db, dispatchId, 'stopped')
    expect(getRemoteDispatch(db, dispatchId)?.task_settled_here).toBe(ABANDONED_HERE)
    reserveRemotePlacement(db, {
      link: getRemoteRunLink(db, conversationId)!,
      taskId,
      retryOf: dispatchId,
      remoteOnlyRetry: true,
      requestKey: 'next',
      creator: { kind: 'system' }
    })
    expect(settleRemoteAttemptHere(db, dispatchId, { endedThere: 'stopped' })).toBe(false)
    recordRemoteStart(db, { conversationId, taskId, requestKey: 'next', dispatchId: 'newer' })
    expect(settleRemoteAttemptHere(db, dispatchId, { endedThere: 'abandoned' })).toBe(false)
    expect(getRemoteDispatch(db, dispatchId)?.worker_state).toBe('ready')
    closeRemoteRunLink(db, conversationId, 'Pairing closed')
    const closed = getRemoteDispatch(db, 'newer')
    expect(settleRemoteAttemptHere(db, 'newer', { endedThere: 'stopped' })).toBe(false)
    expect(getRemoteDispatch(db, 'newer')).toEqual(closed)
  })
})

it('retries a failed remote follow-up, preserves task/retry ancestry, and delivers subsequent follow-up results back to the coordinator', async () => {
  await withPairedServers(async (paired) => {
    const { home, server, homeRpc, serverShow, finishOnServer, deliver } = paired
    const { conversationId, homeRunId, serverRunId, followUp2 } = await setupFailedFollowUp(paired)

    // Preconditions matching #94989: follow-up task lives only on the server, not in the coordinator run.
    expect(homeRunId).not.toBe(serverRunId)
    expect(home.db.tasks.getTask(followUp2.taskId)).toBeUndefined()
    expect(server.db.tasks.getTask(followUp2.taskId)).toMatchObject({
      run_id: serverRunId,
      status: 'failed'
    })
    const homeShowFailed = await homeRpc('orchestration.workerShow', {
      dispatch: followUp2.dispatchId
    })
    expect(homeShowFailed).toMatchObject({
      ok: true,
      result: {
        dispatch: {
          id: followUp2.dispatchId,
          taskId: followUp2.taskId,
          runId: homeRunId,
          status: 'failed'
        }
      }
    })

    // Retry failed follow-up without --worktree (inherits same server workspace) and with requested model/effort.
    const startsBeforeRetry = paired.serverStartCalls()
    const retryParams = {
      from: 'term_coord',
      on: 'server',
      task: followUp2.taskId,
      retryOf: followUp2.dispatchId,
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'medium'
    }
    const retryRes = await homeRpc('orchestration.workerStart', retryParams, 'req_retry_fu2')
    expect(retryRes).toMatchObject({ ok: true })
    const retried = retryRes.result
    if (!isStartReceipt(retried) || !('taskId' in retried) || typeof retried.taskId !== 'string') {
      throw new Error('expected retry start receipt')
    }
    expect(retried).toMatchObject({
      state: 'ready',
      taskId: followUp2.taskId,
      runId: homeRunId,
      serverRunId
    })
    expect(retried).not.toHaveProperty('taskSpec')
    expect(paired.serverStartCalls()).toBe(startsBeforeRetry + 1)

    // Retry start card carries the authoritative remote follow-up task description, never an empty string.
    expect(paired.startCards()).toContainEqual({
      ready: true,
      dispatchId: retried.dispatchId,
      taskId: followUp2.taskId,
      workerAddress: `dispatch:${retried.dispatchId}`,
      task: 'Do second follow-up that fails'
    })

    // Keep the retried worker open so a subsequent follow-up reuses it.
    const keepRetry = await homeRpc(
      'orchestration.workerRetain',
      { dispatch: retried.dispatchId },
      'req_keep_retry'
    )
    expect(keepRetry).toMatchObject({ ok: true })

    // Verify exact ancestry, workspace, and launch preferences on the server.
    const shownOnServer = await serverShow(retried.dispatchId)
    expect(shownOnServer).toMatchObject({
      dispatch: {
        id: retried.dispatchId,
        taskId: followUp2.taskId,
        runId: serverRunId,
        retryOfDispatchId: followUp2.dispatchId
      },
      worker: {
        dispatchId: retried.dispatchId,
        worktreeId: 'repo::worktree'
      }
    })
    const serverWorker = server.db.workerDispatches.getWorkerDispatch(retried.dispatchId)!
    expect(JSON.parse(serverWorker.start_options)).toMatchObject({
      agent: 'codex',
      launch: {
        requested: {
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'medium'
        }
      }
    })

    // Same-key retry replay must not start a second attempt on the server.
    const replayed = await homeRpc('orchestration.workerStart', retryParams, 'req_retry_fu2')
    expect(replayed).toMatchObject({
      ok: true,
      result: { dispatchId: retried.dispatchId, taskId: followUp2.taskId }
    })
    expect(
      server.db.db
        .prepare('SELECT COUNT(*) AS count FROM dispatch_contexts WHERE retry_of_dispatch_id = ?')
        .get(followUp2.dispatchId)
    ).toEqual({ count: 1 })
    // Home still does not synthesize a fake local Task row for the server-only follow-up.
    expect(home.db.tasks.getTask(followUp2.taskId)).toBeUndefined()

    // Retried follow-up succeeds and delivers its result back to the original coordinator.
    deliver(conversationId)
    const retryReportMsgId = finishOnServer(
      retried.dispatchId,
      'succeeded',
      'Retry succeeded',
      'Follow-up 2 completed on retry'
    )
    deliver(conversationId)
    const retryDelivered = home.db.inbox.getMessageById(retryReportMsgId)
    expect(retryDelivered).toMatchObject({
      to_handle: `run:${homeRunId}`,
      type: 'worker_done',
      subject: 'Retry succeeded'
    })
    expect(reconcileLifecycleMessage(home.db, retryDelivered!)).toEqual({ action: 'ignored' })

    // Send a subsequent follow-up to the retried dispatch and verify result delivery to original coordinator.
    const followUp3Res = await homeRpc(
      'orchestration.send',
      {
        from: 'term_coord',
        to: `dispatch:${retried.dispatchId}`,
        subject: 'Follow-up 3',
        body: 'Verify final step after retry'
      },
      'req_fu3'
    )
    expect(followUp3Res.ok).toBe(true)
    const followUp3 = Object(followUp3Res.result)
    expect(followUp3).toMatchObject({ state: 'ready', followUpOf: retried.dispatchId })
    deliver(conversationId)

    const fu3ReportMsgId = finishOnServer(
      followUp3.dispatchId,
      'succeeded',
      'Follow-up 3 succeeded',
      'All checks green after retry'
    )
    deliver(conversationId)

    const fu3Delivered = home.db.inbox.getMessageById(fu3ReportMsgId)
    expect(fu3Delivered).toMatchObject({
      to_handle: `run:${homeRunId}`,
      type: 'worker_done',
      subject: 'Follow-up 3 succeeded',
      body: expect.stringContaining('All checks green after retry')
    })
    expect(reconcileLifecycleMessage(home.db, fu3Delivered!)).toEqual({ action: 'ignored' })
  })
})

it('preserves consumer_fenced and foreign-run ownership boundaries when retrying remote follow-ups', async () => {
  await withPairedServers(async (paired) => {
    const { home, homeRpc } = paired
    const { serverRunId, followUp2 } = await setupFailedFollowUp(paired)
    const startsBefore = paired.serverStartCalls()

    // 1. Coordinator explicitly selecting the server Run is still rejected with consumer_fenced.
    const fencedServerRun = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        run: serverRunId,
        on: 'server',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_fenced_server_run'
    )
    expect(fencedServerRun).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })

    // 2. Unbound caller without a Run is rejected with consumer_fenced.
    const unbound = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_stranger',
        on: 'server',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_unbound'
    )
    expect(unbound).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })

    // 3. Another coordinator bound to a different Run cannot resolve the first Run's follow-up task.
    const otherPaneKey = 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    vi.mocked(home.runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_coord'
        ? coordinatorPaneKey
        : handle === 'term_other_coord'
          ? otherPaneKey
          : null
    )
    const otherRun = home.db.runs.createRun({
      objective: 'Other coordinator Run',
      coordinatorHandle: 'term_other_coord',
      coordinatorPaneKey: otherPaneKey
    })
    const foreign = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_other_coord',
        on: 'server',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_foreign_run'
    )
    expect(foreign).toMatchObject({
      ok: false,
      error: {
        code: 'task_not_found',
        message: `Task ${followUp2.taskId} was not found in Run ${otherRun.id}.`
      }
    })

    // 4. Mismatched --task and --retry-of is rejected without contacting the server.
    const mismatched = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'server',
        task: 'task_nonexistent',
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_mismatched_task'
    )
    expect(mismatched).toMatchObject({ ok: false, error: { code: 'task_not_found' } })

    expect(paired.serverStartCalls()).toBe(startsBefore)
  })
})

it('enforces server, state, recency, and launch-inheritance guards and supports chained retries on remote follow-ups', async () => {
  await withPairedServers(async (paired) => {
    const { server, homeRpc, serverShow, finishOnServer, deliver } = paired
    const { conversationId, followUp1, followUp2 } = await setupFailedFollowUp(paired)
    const startsBefore = paired.serverStartCalls()

    // Wrong paired server is refused before any call leaves home.
    const wrongServer = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'other',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_wrong_server'
    )
    expect(wrongServer).toMatchObject({ ok: false, error: { code: 'task_not_startable' } })

    // Retrying a succeeded follow-up is refused.
    const retrySucceeded = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'server',
        task: followUp1.taskId,
        retryOf: followUp1.dispatchId,
        agent: 'codex'
      },
      'req_retry_succeeded'
    )
    expect(retrySucceeded).toMatchObject({ ok: false, error: { code: 'task_not_startable' } })
    expect(paired.serverStartCalls()).toBe(startsBefore)

    // First retry sets explicit --model/--effort; retrying the stale original failed dispatch afterwards is refused.
    const firstRetry = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'server',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex',
        model: 'gpt-5.4',
        effort: 'medium'
      },
      'req_retry_1'
    )
    expect(firstRetry).toMatchObject({ ok: true })
    const firstRetryDispatchId = String(Object(firstRetry.result).dispatchId)
    deliver(conversationId)

    const staleRetry = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'server',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_retry_stale'
    )
    expect(staleRetry).toMatchObject({ ok: false, error: { code: 'task_not_startable' } })

    // If the first retry also fails, retrying THAT latest dispatch without --model/--effort inherits them and chains retryOfDispatchId.
    finishOnServer(firstRetryDispatchId, 'failed', 'Retry 1 failed', 'Still failing')
    deliver(conversationId)
    const secondRetry = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'server',
        task: followUp2.taskId,
        retryOf: firstRetryDispatchId,
        agent: 'codex'
      },
      'req_retry_2'
    )
    expect(secondRetry).toMatchObject({ ok: true })
    const secondRetryDispatchId = String(Object(secondRetry.result).dispatchId)
    expect(await serverShow(secondRetryDispatchId)).toMatchObject({
      dispatch: {
        id: secondRetryDispatchId,
        taskId: followUp2.taskId,
        retryOfDispatchId: firstRetryDispatchId
      }
    })
    expect(
      JSON.parse(server.db.workerDispatches.getWorkerDispatch(secondRetryDispatchId)!.start_options)
    ).toMatchObject({
      agent: 'codex',
      launch: {
        requested: {
          agent: 'codex',
          model: 'gpt-5.4',
          effort: 'medium'
        }
      }
    })
  })
})

it('fences competing retries during a lost reply and recovers cleanly with one attempt on same-key resend', async () => {
  await withPairedServers(async (paired) => {
    const { home, server, homeRpc } = paired
    const { followUp2 } = await setupFailedFollowUp(paired)
    const retryParams = {
      from: 'term_coord',
      on: 'server',
      task: followUp2.taskId,
      retryOf: followUp2.dispatchId,
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'medium'
    }

    // Server accepts and starts the retry, then the reply is lost before home records it.
    paired.dropNextServerStartReply()
    const lost = await homeRpc('orchestration.workerStart', retryParams, 'req_lost_retry')
    expect(lost).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })

    const startedOnServer = server.db.db
      .prepare('SELECT id FROM dispatch_contexts WHERE retry_of_dispatch_id = ?')
      .all(followUp2.dispatchId)
    expect(startedOnServer).toHaveLength(1)
    const lostDispatchId = String(Object(startedOnServer[0]).id)
    expect(getRemotePlacement(home.db, followUp2.taskId)).toMatchObject({
      state: 'reserved',
      dispatch_id: followUp2.dispatchId
    })
    expect(home.db.tasks.getTask(followUp2.taskId)).toBeUndefined()

    // A competing retry under a different request ID is rejected while the reservation is outstanding.
    const startsWhileReserved = paired.serverStartCalls()
    const competing = await homeRpc('orchestration.workerStart', retryParams, 'req_competing_retry')
    expect(competing).toMatchObject({ ok: false, error: { code: 'task_not_startable' } })
    expect(paired.serverStartCalls()).toBe(startsWhileReserved)

    // Resending with the original request ID replays the single server dispatch and resolves the reservation.
    const recovered = await homeRpc('orchestration.workerStart', retryParams, 'req_lost_retry')
    expect(recovered).toMatchObject({
      ok: true,
      result: {
        dispatchId: lostDispatchId,
        taskId: followUp2.taskId,
        state: 'ready'
      }
    })
    expect(
      server.db.db
        .prepare('SELECT COUNT(*) AS count FROM dispatch_contexts WHERE retry_of_dispatch_id = ?')
        .get(followUp2.dispatchId)
    ).toEqual({ count: 1 })
    expect(getRemotePlacement(home.db, followUp2.taskId)).toMatchObject({
      state: 'accepted',
      dispatch_id: lostDispatchId
    })
    expect(home.db.tasks.getTask(followUp2.taskId)).toBeUndefined()
    expect(paired.startCards()).toContainEqual({
      ready: true,
      dispatchId: lostDispatchId,
      taskId: followUp2.taskId,
      workerAddress: `dispatch:${lostDispatchId}`,
      task: 'Do second follow-up that fails'
    })
  })
})

it('refuses retrying a failed follow-up after its pairing closes before any remote_placements row exists', async () => {
  await withPairedServers(async (paired) => {
    const { home, homeRpc } = paired
    const { conversationId, followUp2 } = await setupFailedFollowUp(paired)
    const startsBefore = paired.serverStartCalls()

    // Confirm no placement row exists yet so closing the link exercises the remote_dispatches SQL branch.
    expect(getRemotePlacement(home.db, followUp2.taskId)).toBeUndefined()
    closeRemoteRunLink(home.db, conversationId, 'The pairing with server was re-made.')

    const refused = await homeRpc(
      'orchestration.workerStart',
      {
        from: 'term_coord',
        on: 'server',
        task: followUp2.taskId,
        retryOf: followUp2.dispatchId,
        agent: 'codex'
      },
      'req_closed_before_placement'
    )
    expect(refused).toMatchObject({ ok: false, error: { code: 'task_not_startable' } })
    expect(paired.serverStartCalls()).toBe(startsBefore)
  })
})
