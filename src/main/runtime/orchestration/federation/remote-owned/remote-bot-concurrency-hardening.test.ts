import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { RemoteOwnedWorkerState } from '../../../../../shared/orchestration/remote-owned-wire'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext, RpcMethod, RpcRequest } from '../../../rpc/core'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordRemoteDispatchState } from '../../db/remote-owned/remote-dispatch-records'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import {
  BOT_WORKER_LIMIT_REACHED_CODE,
  countOccupiedBotWorkerSlots
} from '../../db/worker-dispatch/bot-worker-concurrency'
import {
  effectivePeerBotConcurrency,
  resolveBotConcurrencyPolicyById
} from './remote-bot-concurrency'
import {
  shrinkOtherPeerAllowancesBeforeStart,
  syncRemoteBotConcurrencyAllowances
} from './remote-bot-concurrency-sync'
import { reconcileUnknownRemoteFollowUpHolds } from './remote-bot-follow-up-admission'
import type { RemoteOwnedRuntime } from './remote-owned-calls'
import { routeRemoteOwnedCall } from './remote-owned-route'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'

const orchestrationSendMethod = ORCHESTRATION_METHODS.find((m) => m.name === 'orchestration.send')!
const BOT_CHAT_SESSION = testOrcaSessionId('00000000-0000-4000-8000-0000000000cc')

const dirs: string[] = []
const dbs: OrchestrationDb[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close()
    } catch {
      // ignore already closed DB
    }
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function openDb(existingPath?: string): { db: OrchestrationDb; path: string } {
  const path =
    existingPath ??
    (() => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-remote-bot-hardening-'))
      dirs.push(dir)
      return join(dir, 'orchestration.db')
    })()
  const db = new OrchestrationDb(path)
  dbs.push(db)
  return { db, path }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return BotSchema.parse({
    id: 'bot-alpha',
    name: 'Alpha Bot',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'ws-alpha',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    maxConcurrentWorkers: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  })
}

function makeServer(envId: string, name: string) {
  return {
    environmentId: envId,
    name,
    peerFingerprint: `fp-${envId}`,
    homePeerFingerprint: 'fp-home',
    pairingRevision: 1
  }
}

type CallServerFn = RemoteOwnedRuntime['callOrchestrationWorkerServer']

function makeRuntime(
  db: OrchestrationDb,
  bots: Bot[],
  servers: Record<string, ReturnType<typeof makeServer>>,
  callServer: CallServerFn
): RemoteOwnedRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke runtime.bots.list().
  const botStore = { list: () => bots } as unknown as RemoteOwnedRuntime['bots']
  return {
    getOrchestrationDb: () => db,
    bots: botStore,
    resolveOrchestrationWorkerServer: async (selector: string) => servers[selector]!,
    callOrchestrationWorkerServer: callServer,
    readMachineName: () => 'Home Desktop',
    getRuntimeId: () => 'rt-home',
    notifyMessageArrived: vi.fn()
  }
}

function seedRemoteDispatch(
  db: OrchestrationDb,
  args: {
    runId: string
    server: ReturnType<typeof makeServer>
    taskId: string
    requestKey: string
    dispatchId: string
    botId: string
    settled: boolean
  }
) {
  const link = openRemoteRunLink(db, args.runId, args.server, () => {})
  reserveRemotePlacement(db, {
    link,
    taskId: args.taskId,
    requestKey: args.requestKey,
    creator: { kind: 'session', orcaSessionId: BOT_CHAT_SESSION },
    create: { spec: `spec ${args.taskId}` },
    botConcurrency: { botId: args.botId, botLabel: 'Alpha Bot', limit: 10 }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: args.taskId,
    requestKey: args.requestKey,
    dispatchId: args.dispatchId,
    agent: 'codex'
  })
  if (args.settled) {
    recordRemoteDispatchState(db, args.dispatchId, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
  }
  return link
}

function routeSend(
  runtime: RemoteOwnedRuntime,
  id: string,
  params: Record<string, unknown>,
  requestId?: string
) {
  const request: RpcRequest = {
    id,
    authToken: 'test-token',
    method: 'orchestration.send',
    params,
    ...(requestId ? { orchestrationRequestId: requestId } : {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routeRemoteOwnedCall only accesses RemoteOwnedRuntime members in these tests.
  const fullRuntime = runtime as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OrchestrationMethod's narrowed requires(params) is erased to RpcMethod at dispatch time.
  const method = orchestrationSendMethod as unknown as RpcMethod
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test caller context only needs orchestrationCaller for access checks.
  const ctx = {
    orchestrationCaller: { kind: 'session', orcaSessionId: BOT_CHAT_SESSION }
  } as unknown as RpcContext
  return routeRemoteOwnedCall(fullRuntime, method, request, params, ctx)
}

describe('remote Bot concurrency hardening', () => {
  it('replays same-key retries of a remote follow-up at limit via durable tombstone and requestShow probe', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'replay-follow-up',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_b1',
      requestKey: 'req-b1',
      dispatchId: 'ctx_b1',
      botId: 'bot-alpha',
      settled: true
    })

    const savedAnswer = { dispatchId: 'ctx_b2', taskId: 'task_b2', messageId: 'msg_1' }
    const callServer = vi.fn<CallServerFn>((_envId, method) => {
      if (method === 'orchestration.send') {
        return Promise.resolve(savedAnswer)
      }
      if (method === 'orchestration.requestShow') {
        return Promise.resolve({ state: 'completed', receipt: savedAnswer })
      }
      return Promise.resolve({ workers: [] })
    })
    const runtime = makeRuntime(db, [makeBot({ maxConcurrentWorkers: 1 })], { 'env-b': serverB }, callServer)
    const params = { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_b1', message: 'follow up' }

    // First send succeeds and fills the Bot's only slot (1/1).
    const first = await routeSend(runtime, 'rpc-1', params, 'retry-key-1')
    expect(first.handled).toBe(true)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // Same-key retry at 1/1 hits the confirmed tombstone and replays without failing.
    const replay = await routeSend(runtime, 'rpc-2', params, 'retry-key-1')
    expect(replay.handled).toBe(true)

    // Even if no local tombstone exists, an explicit retry key probes requestShow and replays.
    db.db.exec('DELETE FROM remote_follow_up_holds')
    const probedReplay = await routeSend(runtime, 'rpc-3', params, 'retry-key-1')
    expect(probedReplay.handled).toBe(true)
    expect(callServer).toHaveBeenCalledWith(
      'env-b',
      'orchestration.requestShow',
      expect.objectContaining({ request: expect.any(String) }),
      5_000,
      expect.any(Object),
      expect.any(Object)
    )
  })

  it('persists a timed-out remote follow-up hold across restart, allows same-key retry, and reconciles via requestShow or import', async () => {
    const { db, path } = openDb()
    const run = db.createRun({
      objective: 'lost-answer-hold',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const linkB = seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_b1',
      requestKey: 'req-b1',
      dispatchId: 'ctx_b1',
      botId: 'bot-alpha',
      settled: true
    })

    // First send times out (answer lost in transit).
    let firstForwardKey = ''
    const timeoutCall = vi.fn<CallServerFn>((_envId, _method, _params, _timeout, options) => {
      if (options?.orchestrationRequestId) {
        firstForwardKey = options.orchestrationRequestId
      }
      return Promise.reject(new Error('Request timed out'))
    })
    const runtime1 = makeRuntime(db, [makeBot({ maxConcurrentWorkers: 1 })], { 'env-b': serverB }, timeoutCall)
    const params = { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_b1', message: 'follow up' }
    await expect(routeSend(runtime1, 'rpc-timeout', params, 'lost-key-1')).rejects.toThrow()
    expect(firstForwardKey).not.toBe('')

    // Close and reopen DB to verify the reserved hold survives restart and blocks new starts.
    db.close()
    const { db: reopened } = openDb(path)
    expect(countOccupiedBotWorkerSlots(reopened, { botId: 'bot-alpha' })).toBe(1)

    // Different caller/request is rejected while the timed-out hold is still unresolved.
    const pendingProbe = vi.fn<CallServerFn>((_envId, method, callParams) => {
      if (method === 'orchestration.requestShow') {
        const req =
          callParams && typeof callParams === 'object' ? Reflect.get(callParams, 'request') : ''
        // Only the original lost-key-1 forward key is pending on the server; different-key is absent.
        return Promise.resolve({
          state: req === firstForwardKey ? 'pending' : 'absent'
        })
      }
      return Promise.resolve({ dispatchId: 'ctx_b2', taskId: 'task_b2' })
    })
    const runtime2 = makeRuntime(
      reopened,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      pendingProbe
    )
    await expect(routeSend(runtime2, 'rpc-other', params, 'different-key')).rejects.toMatchObject({
      code: BOT_WORKER_LIMIT_REACHED_CODE
    })

    // Same-key retry reuses the reserved hold without double-counting and resolves it on answer.
    const resolved = await routeSend(runtime2, 'rpc-retry', params, 'lost-key-1')
    expect(resolved.handled).toBe(true)
    expect(countOccupiedBotWorkerSlots(reopened, { botId: 'bot-alpha' })).toBe(1)

    // Verify reconciliation also clears an orphaned hold when server reports requestShow -> absent.
    recordRemoteDispatchState(reopened, 'ctx_b2', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    const timeoutCall2 = vi.fn<CallServerFn>().mockRejectedValue(new Error('socket closed'))
    const runtime3 = makeRuntime(
      reopened,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      timeoutCall2
    )
    await expect(routeSend(runtime3, 'rpc-timeout-2', params, 'lost-key-2')).rejects.toThrow()
    expect(countOccupiedBotWorkerSlots(reopened, { botId: 'bot-alpha' })).toBe(1)

    const absentProbe = vi.fn<CallServerFn>().mockResolvedValue({ state: 'absent' })
    const runtime4 = makeRuntime(
      reopened,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      absentProbe
    )
    expect(await reconcileUnknownRemoteFollowUpHolds(runtime4, 'bot-alpha')).toBe(1)
    expect(countOccupiedBotWorkerSlots(reopened, { botId: 'bot-alpha' })).toBe(0)

    // Verify federation worker_state import resolves a reserved hold without double-counting.
    await expect(routeSend(runtime3, 'rpc-timeout-3', params, 'lost-key-3')).rejects.toThrow()
    expect(countOccupiedBotWorkerSlots(reopened, { botId: 'bot-alpha' })).toBe(1)
    importRemoteOwnedItem(
      reopened,
      remoteServerPin(serverB),
      {
        messageId: 'item_import_1',
        conversationId: linkB.conversation_id,
        sequence: 1,
        kind: 'worker_state',
        payload: JSON.stringify({
          v: 1,
          id: 'item_import_1',
          homeRunId: run.id,
          peerRunId: 'peer-run-1',
          dispatch: {
            id: 'ctx_b3',
            taskId: 'task_b3',
            status: 'dispatched',
            workerState: 'ready',
            lastFailure: null,
            agent: 'codex',
            followUpOf: 'ctx_b1',
            terminalRetained: false
          },
          task: { status: 'dispatched', result: null },
          correctedUnobservedPrompt: false,
          removed: null
        })
      },
      { name: serverB.name, notify: () => {} }
    )
    expect(countOccupiedBotWorkerSlots(reopened, { botId: 'bot-alpha' })).toBe(1)
  })

  it('partitions multi-server allowances disjointly and fails closed if a peer holding excess allowance cannot shrink', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'multi-server-partition',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const serverC = makeServer('env-c', 'Server C')
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_b1',
      requestKey: 'req-b1',
      dispatchId: 'ctx_b1',
      botId: 'bot-alpha',
      settled: false
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverC,
      taskId: 'task_c1',
      requestKey: 'req-c1',
      dispatchId: 'ctx_c1',
      botId: 'bot-alpha',
      settled: false
    })

    const bot = makeBot({ maxConcurrentWorkers: 3 })
    const callServer = vi.fn<CallServerFn>().mockResolvedValue({ workers: [] })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB, 'env-c': serverC }, callServer)
    const policy = resolveBotConcurrencyPolicyById(runtime, db, 'bot-alpha')

    // With limit = 3 and 1 active worker on each server, disjoint allowances sum to <= 3 (2 + 1).
    const forB = effectivePeerBotConcurrency(db, 'env-b', policy)
    const forC = effectivePeerBotConcurrency(db, 'env-c', policy)
    expect((forB?.limit ?? 0) + (forC?.limit ?? 0)).toBe(3)
    expect(forB?.limit).toBe(2)
    expect(forC?.limit).toBe(1)

    // Sync confirms env-b holds allowance = 2 (1 excess slot).
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')

    // If env-b is unreachable when Home wants to take that free slot, pre-start shrink fails closed.
    const offlineB = vi.fn<CallServerFn>((envId) => {
      if (envId === 'env-b') {
        return Promise.reject(new Error('ECONNREFUSED'))
      }
      return Promise.resolve({ workers: [] })
    })
    const runtimeOfflineB = makeRuntime(db, [bot], { 'env-b': serverB, 'env-c': serverC }, offlineB)
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(runtimeOfflineB, 'bot-alpha', {
        excludeEnvironmentId: 'env-c',
        pendingAdditionalSlots: 1
      })
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
  })

  it('emits terminalRetained on peer_run worker_state items until the retained terminal is released', () => {
    const { db } = openDb()
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'fp-home',
      peerRun: {
        runId: 'run-home-keep',
        conversationId: 'peerconv_99999999-9999-4999-8999-999999999999',
        label: 'Home Desktop',
        botConcurrency: { botId: 'bot-alpha', botLabel: 'Alpha Bot', limit: 1, revision: 1 }
      }
    })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskRunId: peerRun.run_id,
      taskSpec: 'remote kept-open worker',
      startOptions: { mode: 'test' }
    })
    db.recordCreatedWorkerTerminalCustody({
      dispatchId: started.dispatch.id,
      handle: 'term_peer_1',
      paneKey: 'pane_peer_1',
      processIncarnation: 'epoch-1:peer-1',
      hostScope: '{"kind":"local"}',
      worktreeId: 'wt_peer_1'
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    db.retainWorkerTerminalResource(started.dispatch.id)
    db.settleWorkerReport({
      taskId: started.task.id,
      dispatchId: started.dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })

    const readLatestState = () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federation_relay_items returns { kind, payload } rows.
      const items = db.db
        .prepare(
          `SELECT kind, payload FROM federation_relay_items WHERE dispatch_id = ? ORDER BY sequence ASC`
        )
        .all(peerRun.conversation_id) as { kind: string; payload: string }[]
      const states = items
        .filter((item) => item.kind === 'worker_state')
        .map((item) => RemoteOwnedWorkerState.parse(JSON.parse(item.payload)))
      return states.at(-1)?.dispatch
    }

    expect(readLatestState()?.workerState).toBe('succeeded')
    expect(readLatestState()?.terminalRetained).toBe(true)

    // Still retained while release is requested/in-progress.
    db.requestWorkerTerminalRelease(started.dispatch.id)
    expect(readLatestState()?.terminalRetained).toBe(true)

    // Cleared once release completes.
    const resource = db.getWorkerTerminalResourceByOwner(started.dispatch.id)!
    db.settleWorkerTerminalRelease(resource.id, started.dispatch.id)
    expect(readLatestState()?.terminalRetained).toBe(false)
  })
})
