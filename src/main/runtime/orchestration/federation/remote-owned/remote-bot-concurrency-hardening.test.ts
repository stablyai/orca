import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { RemoteOwnedWorkerState } from '../../../../../shared/orchestration/remote-owned-wire'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext, RpcMethod, RpcRequest } from '../../../rpc/core'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  getRemoteDispatch,
  recordRemoteDispatchState
} from '../../db/remote-owned/remote-dispatch-records'
import { listReconcilableRemoteFollowUpHolds } from '../../db/remote-owned/remote-follow-up-holds'
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
import {
  BOT_WORKER_LIMIT_REACHED_CODE,
  countOccupiedBotWorkerSlots
} from '../../db/worker-dispatch/bot-worker-concurrency'
import { OrchestrationError } from '../../orchestration-error'
import {
  acquirePendingLocalBotSlot,
  effectivePeerBotConcurrency,
  nextRemoteBotAllowanceRevision,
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
import { ORCHESTRATION_WORKER_LIST_METHOD } from '../../../rpc/methods/orchestration/worker/worker-list-method'
import { dispatchTaskToWorker } from '../../coordinator/dispatch/coordinator-task-dispatch'
import type { CoordinatorRuntime } from '../../coordinator/coordinator-runtime-contract'
import { peerCoordinatorCaller } from '../../addressing/orchestration-caller-identity'
import { peerBotScopeId } from '../../../../bots/bot-peer-worker-limit'

const orchestrationSendMethod = ORCHESTRATION_METHODS.find((m) => m.name === 'orchestration.send')!
const orchestrationDispatchMethod = ORCHESTRATION_METHODS.find(
  (m) => m.name === 'orchestration.dispatch'
)!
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
    botId: string | null
    settled: boolean
    terminalRetained?: boolean
  }
) {
  const link = openRemoteRunLink(db, args.runId, args.server, () => {})
  reserveRemotePlacement(db, {
    link,
    taskId: args.taskId,
    requestKey: args.requestKey,
    creator: { kind: 'session', orcaSessionId: BOT_CHAT_SESSION },
    create: { spec: `spec ${args.taskId}` },
    ...(args.botId
      ? { botConcurrency: { botId: args.botId, botLabel: 'Alpha Bot', limit: 10 } }
      : {})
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
      agent: 'codex',
      ...(args.terminalRetained ? { terminal_retained: 1 } : {})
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
    const runtime = makeRuntime(
      db,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      callServer
    )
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
    const runtime1 = makeRuntime(
      db,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      timeoutCall
    )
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
    expect(listReconcilableRemoteFollowUpHolds(reopened, 'bot-alpha')).toHaveLength(0)
    expect(getRemoteDispatch(reopened, 'ctx_b3')).toMatchObject({
      dispatch_id: 'ctx_b3',
      bot_id: 'bot-alpha'
    })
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

  it('transfers a kept-open remote worker slot to its follow-up at limit 1 while blocking concurrent second follow-ups', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'kept-open remote follow-up',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 1 })

    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_keep_1',
      requestKey: 'req_keep_1',
      dispatchId: 'ctx_keep_1',
      botId: 'bot-alpha',
      settled: true
    })
    recordRemoteDispatchState(db, 'ctx_keep_1', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex',
      terminal_retained: 1
    })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    let releaseFirstSend!: (value: unknown) => void
    let markFirstSent!: () => void
    const firstSent = new Promise<void>((resolve) => {
      markFirstSent = resolve
    })
    let calls = 0
    let observedAllowance: number | null | undefined
    const callServer = vi
      .fn<CallServerFn>()
      .mockImplementation(async (_envId, method, _p, _t, meta) => {
        if (method === 'orchestration.requestShow') {
          return { state: 'absent' }
        }
        calls += 1
        observedAllowance = meta?.orchestrationPeerRun?.botConcurrency?.limit
        markFirstSent()
        return await new Promise((resolve) => {
          releaseFirstSend = resolve
        })
      })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)

    const firstFollowUp = routeSend(
      runtime,
      'req-keep-1',
      { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_keep_1', message: 'follow up 1' },
      'follow-up-keep-1'
    )
    await firstSent

    // Follow-up #1 was admitted at limit=1, handed limit=1 to Server B, and keeps total occupied at 1.
    expect(calls).toBe(1)
    expect(observedAllowance).toBe(1)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // A concurrent follow-up targeting the same kept-open worker cannot claim the transfer a second time.
    await expect(
      routeSend(
        runtime,
        'req-keep-2',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_keep_1', message: 'follow up 2' },
        'follow-up-keep-2'
      )
    ).rejects.toMatchObject({
      code: BOT_WORKER_LIMIT_REACHED_CODE
    })
    expect(calls).toBe(1)

    releaseFirstSend({ dispatchId: 'ctx_keep_2', taskId: 'task_keep_2' })
    await expect(firstFollowUp).resolves.toEqual({
      handled: true,
      result: { dispatchId: 'ctx_keep_2', taskId: 'task_keep_2' }
    })

    // Confirmed handoff clears the old retained flag and keeps total occupied at 1.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selected column matches projected shape.
    const oldRow = db.db
      .prepare('SELECT terminal_retained FROM remote_dispatches WHERE dispatch_id = ?')
      .get('ctx_keep_1') as { terminal_retained: number }
    expect(oldRow.terminal_retained).toBe(0)
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)
  })

  it('blocks local starts after restart when an open peer has an unknown allowance and is unreachable even at higher limits', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'post-restart unknown peer allowance',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 5 })

    // Seed a settled (released) remote dispatch so Server B has an open link attributed to bot-alpha
    // with 0 occupied workers on Server B, and a fresh DB instance has no known granted allowance.
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_done_b',
      requestKey: 'req_done_b',
      dispatchId: 'ctx_done_b',
      botId: 'bot-alpha',
      settled: true
    })

    // Unreachable Server B with unknown prior allowance must block local start even when limit = 5,
    // and report persisted occupiedSlots (0) rather than occupied + pending.
    const offlineCall = vi
      .fn<CallServerFn>()
      .mockRejectedValue(new OrchestrationError('peer_unreachable', 'offline'))
    const offlineRuntime = makeRuntime(db, [bot], { 'env-b': serverB }, offlineCall)
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(offlineRuntime, 'bot-alpha', {
        pendingAdditionalSlots: 1
      })
    ).rejects.toMatchObject({
      code: BOT_WORKER_LIMIT_REACHED_CODE,
      data: expect.objectContaining({ occupiedSlots: 0 })
    })

    // Once Server B is reachable and confirms its shrunk allowance, the local start proceeds.
    const onlineLimits: (number | null | undefined)[] = []
    const onlineCall = vi
      .fn<CallServerFn>()
      .mockImplementation(async (_envId, _m, _p, _t, meta) => {
        onlineLimits.push(meta?.orchestrationPeerRun?.botConcurrency?.limit)
        return { workers: [] }
      })
    const onlineRuntime = makeRuntime(db, [bot], { 'env-b': serverB }, onlineCall)
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(onlineRuntime, 'bot-alpha', {
        pendingAdditionalSlots: 1
      })
    ).resolves.toBeUndefined()
    expect(onlineLimits).toEqual([4])
  })

  it('persists monotonic Bot allowance revisions across restarts and backward clock jumps', () => {
    const { db, path } = openDb()
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      nowSpy.mockReturnValue(2_000_000_000_000)
      const rev1 = nextRemoteBotAllowanceRevision(db, 'bot-alpha')
      expect(rev1).toBe(2_000_000_000_000)
      db.close()

      // Simulate restart with wall clock jumping backward.
      nowSpy.mockReturnValue(1_000_000_000_000)
      const { db: reopened } = openDb(path)
      const rev2 = nextRemoteBotAllowanceRevision(reopened, 'bot-alpha')
      const rev3 = nextRemoteBotAllowanceRevision(reopened, 'bot-alpha')
      expect(rev2).toBe(rev1 + 1)
      expect(rev3).toBe(rev2 + 1)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('keeps an ambiguous timed-out allowance expansion conservatively granted until a higher revision confirms', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'ambiguous allowance expansion',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 1 })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_amb_b',
      requestKey: 'req_amb_b',
      dispatchId: 'ctx_amb_b',
      botId: 'bot-alpha',
      settled: true
    })

    // Step 1: Confirm allowance 0 on Server B (with 1 pending local slot).
    const confirmZero = vi.fn<CallServerFn>().mockResolvedValue({ workers: [] })
    const runtimeConfirm = makeRuntime(db, [bot], { 'env-b': serverB }, confirmZero)
    await shrinkOtherPeerAllowancesBeforeStart(runtimeConfirm, 'bot-alpha', {
      pendingAdditionalSlots: 1
    })
    expect(confirmZero).toHaveBeenCalledTimes(1)

    // Step 2: Sync attempts to expand Server B back to 1, but the RPC times out (ambiguous).
    const timeoutCall = vi
      .fn<CallServerFn>()
      .mockRejectedValue(new OrchestrationError('remote_timeout', 'timed out after send'))
    const runtimeTimeout = makeRuntime(db, [bot], { 'env-b': serverB }, timeoutCall)
    await syncRemoteBotConcurrencyAllowances(runtimeTimeout, 'bot-alpha')
    expect(timeoutCall).toHaveBeenCalledTimes(1)

    // Step 3: Next local start must NOT treat Server B as safely at 0; unreachable shrink fails closed.
    const offlineCall = vi
      .fn<CallServerFn>()
      .mockRejectedValue(new OrchestrationError('peer_unreachable', 'offline'))
    const runtimeOffline = makeRuntime(db, [bot], { 'env-b': serverB }, offlineCall)
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(runtimeOffline, 'bot-alpha', {
        pendingAdditionalSlots: 1
      })
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
  })

  it('keeps peer allowance shrunk across concurrent syncs while a pending local slot is held', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'pending local slot vs concurrent sync',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 1 })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_pend_b',
      requestKey: 'req_pend_b',
      dispatchId: 'ctx_pend_b',
      botId: 'bot-alpha',
      settled: true
    })

    const sentLimits: (number | null | undefined)[] = []
    let releaseFirstRpc!: () => void
    let markFirstRpc!: () => void
    const firstRpcStarted = new Promise<void>((resolve) => {
      markFirstRpc = resolve
    })
    const callServer = vi
      .fn<CallServerFn>()
      .mockImplementation(async (_envId, _m, _p, _t, meta) => {
        sentLimits.push(meta?.orchestrationPeerRun?.botConcurrency?.limit)
        if (sentLimits.length === 1) {
          markFirstRpc()
          await new Promise<void>((resolve) => {
            releaseFirstRpc = resolve
          })
        }
        return { workers: [] }
      })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)

    const releaseLocalSlot = acquirePendingLocalBotSlot(db, 'bot-alpha')
    const shrinkPromise = shrinkOtherPeerAllowancesBeforeStart(runtime, 'bot-alpha')
    await firstRpcStarted
    // Concurrent background sync joins the active sync slot while local start is still pending.
    const backgroundSync = syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha', { force: true })
    releaseFirstRpc()
    await Promise.all([shrinkPromise, backgroundSync])
    // Every RPC sent while the local slot is pending must keep Server B at allowance 0.
    expect(sentLimits.every((limit) => limit === 0)).toBe(true)
    releaseLocalSlot()
  })

  it('prevents a shared-key retry failure or stale reconciliation probe from deleting an active hold', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'shared request key hold races',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 1 })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_race_1',
      requestKey: 'req_race_1',
      dispatchId: 'ctx_race_1',
      botId: 'bot-alpha',
      settled: true
    })

    let releaseCallA!: () => void
    let markCallASent!: () => void
    const callASent = new Promise<void>((resolve) => {
      markCallASent = resolve
    })
    let callNum = 0
    const callServer = vi.fn<CallServerFn>().mockImplementation(async () => {
      callNum += 1
      if (callNum === 1) {
        markCallASent()
        await new Promise<void>((resolve) => {
          releaseCallA = resolve
        })
        throw new Error('answer lost')
      }
      // Concurrent Call B gets a definite-no-effect rejection from the server.
      throw new OrchestrationError('not_sent', 'never sent', { effectsApplied: false })
    })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)

    const callA = routeSend(
      runtime,
      'req-a',
      { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_race_1', message: 'follow up' },
      'shared-key-1'
    )
    await callASent
    await expect(
      routeSend(
        runtime,
        'req-b',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_race_1', message: 'follow up' },
        'shared-key-1'
      )
    ).rejects.toThrow('never sent')
    // Call B's definite-no-effect failure must NOT delete the shared hold while Call A is in flight.
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    releaseCallA()
    await expect(callA).rejects.toThrow('answer lost')
    // Call A ended ambiguously, so the hold stays persisted.
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // Now simulate reconciliation probing 'absent' while a same-key retry reuses the hold mid-probe.
    let releaseProbe!: (value: unknown) => void
    let markProbeStarted!: () => void
    const probeStarted = new Promise<void>((resolve) => {
      markProbeStarted = resolve
    })
    const reconcileCall = vi.fn<CallServerFn>().mockImplementation(async (_envId, method) => {
      if (method === 'orchestration.requestShow') {
        markProbeStarted()
        return await new Promise((resolve) => {
          releaseProbe = resolve
        })
      }
      throw new Error('retry also timed out')
    })
    const reconcileRuntime = makeRuntime(db, [bot], { 'env-b': serverB }, reconcileCall)

    const reconcilePromise = reconcileUnknownRemoteFollowUpHolds(reconcileRuntime, 'bot-alpha')
    await probeStarted
    // Same-key retry reuses the hold and bumps attempt_generation before probe returns 'absent'.
    await expect(
      routeSend(
        reconcileRuntime,
        'req-c',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_race_1', message: 'follow up' },
        'shared-key-1'
      )
    ).rejects.toThrow('retry also timed out')
    releaseProbe({ state: 'absent' })
    await expect(reconcilePromise).resolves.toBe(0)
    // Stale 'absent' probe did NOT delete the hold reused by the newer retry!
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)
  })

  it('counts unshrunk peers when another peer shrink fails (fail-closed across all open peers)', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'multi-peer partial shrink failure',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const serverC = makeServer('env-c', 'Server C')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 3 })
    // Open links to both peers with 0 occupied slots (B gets 2, C gets 1).
    openRemoteRunLink(db, run.id, serverB, () => undefined)
    openRemoteRunLink(db, run.id, serverC, () => undefined)
    // Seed a settled dispatch on each so listOpenRemoteRunLinksByEnvironmentForBot includes both peers.
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_part_b',
      requestKey: 'req_part_b',
      dispatchId: 'ctx_part_b',
      botId: 'bot-alpha',
      settled: true
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverC,
      taskId: 'task_part_c',
      requestKey: 'req_part_c',
      dispatchId: 'ctx_part_c',
      botId: 'bot-alpha',
      settled: true
    })

    let failEnvB = false
    const callServer = vi.fn<CallServerFn>().mockImplementation(async (envId) => {
      if (failEnvB && envId === 'env-b') {
        throw new Error('env-b offline')
      }
      return { workers: [] }
    })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB, 'env-c': serverC }, callServer)

    // Initial sync grants env-b=2 and env-c=1.
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')

    // Local start acquires 1 pending slot: desired becomes env-b=1, env-c=1 (so env-c is NOT in
    // toShrink). When env-b fails to shrink, total capacity is 1 (local) + 2 (env-b) + 1 (env-c) = 4 > 3.
    failEnvB = true
    const releasePending = acquirePendingLocalBotSlot(db, 'bot-alpha')
    try {
      await expect(
        shrinkOtherPeerAllowancesBeforeStart(runtime, 'bot-alpha')
      ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
    } finally {
      releasePending()
    }
  })

  it('blocks a same-key reused follow-up from forwarding before the original peer shrink completes', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'reused follow-up waits on peer shrink',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverA = makeServer('env-a', 'Server A')
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({ id: 'bot-alpha', maxConcurrentWorkers: 1 })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverA,
      taskId: 'task_sh_a',
      requestKey: 'req_sh_a',
      dispatchId: 'ctx_sh_a',
      botId: 'bot-alpha',
      settled: true
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_sh_b',
      requestKey: 'req_sh_b',
      dispatchId: 'ctx_sh_b',
      botId: 'bot-alpha',
      settled: true
    })

    const events: string[] = []
    let releaseShrink!: () => void
    let markShrinkStarted!: () => void
    const shrinkStarted = new Promise<void>((resolve) => {
      markShrinkStarted = resolve
    })
    let blockShrink = false
    const callServer = vi.fn<CallServerFn>().mockImplementation(async (envId, method) => {
      if (method === 'orchestration.workerList') {
        if (blockShrink && envId === 'env-a') {
          events.push('shrink-start')
          markShrinkStarted()
          await new Promise<void>((resolve) => {
            releaseShrink = resolve
          })
          events.push('shrink-done')
        }
        return { workers: [] }
      }
      events.push(`send:${envId}`)
      return {
        status: 'sent',
        taskId: 'task_sh_b_next',
        dispatchId: 'ctx_sh_b_next',
        worktreeId: 'wt_b',
        workerState: 'running'
      }
    })
    const runtime = makeRuntime(db, [bot], { 'env-a': serverA, 'env-b': serverB }, callServer)

    // Initial sync grants env-a=1 (index 0 in environment_id ASC order) and env-b=0.
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')
    blockShrink = true

    const attempt1 = routeSend(
      runtime,
      'req-sh-1',
      { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_sh_b', message: 'follow up' },
      'shared-shrink-key'
    )
    await shrinkStarted

    // Concurrent same-key retry reuses the hold while env-a shrink is still in flight.
    const attempt2 = routeSend(
      runtime,
      'req-sh-2',
      { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_sh_b', message: 'follow up' },
      'shared-shrink-key'
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Neither attempt may forward orchestration.send before shrink finishes.
    expect(events).toEqual(['shrink-start'])

    releaseShrink()
    await Promise.all([attempt1, attempt2])
    const shrinkDoneIdx = events.indexOf('shrink-done')
    const firstSendIdx = events.indexOf('send:env-b')
    expect(shrinkDoneIdx).toBeGreaterThanOrEqual(0)
    expect(firstSendIdx).toBeGreaterThan(shrinkDoneIdx)
  })

  it('transfers a legacy untagged kept-open remote worker slot to its follow-up at limit 1', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'legacy retained remote follow-up',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 1
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_leg_1',
      requestKey: 'req_leg_1',
      dispatchId: 'ctx_leg_1',
      botId: null,
      settled: true,
      terminalRetained: true
    })

    const policy = resolveBotConcurrencyPolicyById(
      makeRuntime(db, [bot], { 'env-b': serverB }, vi.fn<CallServerFn>()),
      db,
      'bot-alpha'
    )
    expect(
      countOccupiedBotWorkerSlots(db, {
        botId: 'bot-alpha',
        resolveLegacyBotId: policy?.resolveLegacyBotId
      })
    ).toBe(1)

    const callServer = vi.fn<CallServerFn>().mockResolvedValue({
      status: 'sent',
      taskId: 'task_leg_2',
      dispatchId: 'ctx_leg_2',
      worktreeId: 'wt_b',
      workerState: 'running'
    })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)

    await expect(
      routeSend(
        runtime,
        'req-leg-follow',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_leg_1', message: 'follow up' },
        'legacy-follow-key'
      )
    ).resolves.toMatchObject({
      handled: true,
      result: { status: 'sent', dispatchId: 'ctx_leg_2' }
    })

    expect(getRemoteDispatch(db, 'ctx_leg_1')?.bot_id).toBe('bot-alpha')
    expect(getRemoteDispatch(db, 'ctx_leg_1')?.terminal_retained).toBe(0)
    expect(
      countOccupiedBotWorkerSlots(db, {
        botId: 'bot-alpha',
        resolveLegacyBotId: policy?.resolveLegacyBotId
      })
    ).toBe(1)
  })

  it('refuses retained-slot transfer when worker_state is still running despite completed dispatch status', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'running retained remote worker',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 1
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_run_ret_1',
      requestKey: 'req_run_ret_1',
      dispatchId: 'ctx_run_ret_1',
      botId: 'bot-alpha',
      settled: false
    })
    recordRemoteDispatchState(db, 'ctx_run_ret_1', {
      status: 'completed',
      worker_state: 'running',
      last_failure: null,
      agent: 'codex',
      terminal_retained: 1
    })

    const callServer = vi.fn<CallServerFn>()
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)

    await expect(
      routeSend(
        runtime,
        'req-run-ret-follow',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_run_ret_1', message: 'follow up' },
        'run-ret-follow-key'
      )
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
    expect(callServer.mock.calls.some(([, method]) => method === 'orchestration.send')).toBe(false)
  })

  it('shrinks peer allowances before forwarding a retained-slot follow-up that enters the partition', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'legacy retained peer partition shrink',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const server0 = makeServer('env-0', 'Server 0')
    const serverA = makeServer('env-a', 'Server A')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 3
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: server0,
      taskId: 'task_leg_p0',
      requestKey: 'req_leg_p0',
      dispatchId: 'ctx_leg_p0',
      botId: null,
      settled: true,
      terminalRetained: true
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverA,
      taskId: 'task_leg_pa',
      requestKey: 'req_leg_pa',
      dispatchId: 'ctx_leg_pa',
      botId: 'bot-alpha',
      settled: false
    })

    const events: string[] = []
    const callServer = vi.fn<CallServerFn>().mockImplementation(async (envId, method) => {
      events.push(`${method}:${envId}`)
      if (method === 'orchestration.workerList') {
        return { workers: [] }
      }
      return {
        status: 'sent',
        taskId: 'task_leg_p0_next',
        dispatchId: 'ctx_leg_p0_next',
        worktreeId: 'wt_0',
        workerState: 'running'
      }
    })
    const runtime = makeRuntime(db, [bot], { 'env-0': server0, 'env-a': serverA }, callServer)

    // Before env-0 is back-tagged, env-a is the only tagged peer and receives grant 2 (1 active + 1 free).
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')
    events.length = 0

    // Follow-up on legacy env-0 back-tags env-0 and sorts it before env-a, so env-a must shrink
    // before orchestration.send forwards to env-0.
    await routeSend(
      runtime,
      'req-leg-p0-follow',
      { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_leg_p0', message: 'follow up' },
      'legacy-partition-key'
    )
    const shrinkIdx = events.indexOf('orchestration.workerList:env-a')
    const sendIdx = events.indexOf('orchestration.send:env-0')
    expect(shrinkIdx).toBeGreaterThanOrEqual(0)
    expect(sendIdx).toBeGreaterThan(shrinkIdx)
  })

  it('preserves a reserved hold from an earlier unanswered attempt when a later same-key retry fails', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'same-key retry after ambiguous timeout',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 1
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_retry_keep_1',
      requestKey: 'req_retry_keep_1',
      dispatchId: 'ctx_retry_keep_1',
      botId: 'bot-alpha',
      settled: true
    })

    let sendCalls = 0
    let stickyForwardedKey: string | undefined
    const callServer = vi
      .fn<CallServerFn>()
      .mockImplementation(async (_envId, method, params, _timeoutMs, meta) => {
        if (method === 'orchestration.requestShow') {
          const request =
            params && typeof params === 'object' ? Reflect.get(params, 'request') : undefined
          return { state: request === stickyForwardedKey ? 'pending' : 'absent' }
        }
        if (method === 'orchestration.send') {
          sendCalls += 1
          if (sendCalls === 1) {
            stickyForwardedKey =
              meta &&
              typeof meta === 'object' &&
              typeof Reflect.get(meta, 'orchestrationRequestId') === 'string'
                ? String(Reflect.get(meta, 'orchestrationRequestId'))
                : undefined
            throw new Error('connection dropped waiting for reply')
          }
          throw new OrchestrationError('invalid_request', 'rejected before execution', {
            effectsApplied: false
          })
        }
        return { workers: [] }
      })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)

    // Attempt 1 times out ambiguously -> hold stays reserved.
    await expect(
      routeSend(
        runtime,
        'req-keep-1',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_retry_keep_1', message: 'follow up' },
        'sticky-ambiguous-key'
      )
    ).rejects.toThrow('connection dropped')
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // Attempt 2 retries with the same key and fails with a definite-no-effect error ->
    // the hold from the earlier unanswered attempt MUST stay reserved.
    await expect(
      routeSend(
        runtime,
        'req-keep-2',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_retry_keep_1', message: 'follow up' },
        'sticky-ambiguous-key'
      )
    ).rejects.toMatchObject({ code: 'invalid_request' })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(1)

    // A different follow-up must still be blocked by the preserved hold.
    await expect(
      routeSend(
        runtime,
        'req-keep-3',
        { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_retry_keep_1', message: 'different follow up' },
        'other-follow-up-key'
      )
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
  })

  it('blocks local admission after shrink succeeds when the peer still reports unreported running helpers', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'peer shrink confirms live occupied slots',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 2
    })
    // Home only knows about 1 remote worker on Server B.
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_shrink_live_1',
      requestKey: 'req_shrink_live_1',
      dispatchId: 'ctx_shrink_live_1',
      botId: 'bot-alpha',
      settled: false
    })

    // First sync grants Server B allowance 2 (1 active + 1 free).
    let peerOccupiedSlots = 1
    const callServer = vi.fn<CallServerFn>().mockImplementation(async (_envId, method) => {
      if (method === 'orchestration.workerList') {
        return {
          workers: [],
          peerBotConcurrency: { botId: 'bot-alpha', occupiedSlots: peerOccupiedSlots }
        }
      }
      return {}
    })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')

    // Before Home learns about it, Server B starts a nested helper -> now occupies 2 slots.
    peerOccupiedSlots = 2

    // Home tries to admit a local worker: Server B accepts the shrunk limit=1, BUT reports
    // occupiedSlots=2, so Home must refuse the local start instead of admitting a 3rd worker.
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(runtime, 'bot-alpha', { pendingAdditionalSlots: 1 })
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })

    // Retrying while Server B still reports occupiedSlots=2 re-polls and stays blocked.
    const callsBeforeRetry = callServer.mock.calls.length
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(runtime, 'bot-alpha', { pendingAdditionalSlots: 1 })
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
    expect(callServer.mock.calls.length).toBeGreaterThan(callsBeforeRetry)

    // Once the peer helper finishes and reports occupiedSlots=1, Home admits the local worker.
    peerOccupiedSlots = 1
    await expect(
      shrinkOtherPeerAllowancesBeforeStart(runtime, 'bot-alpha', { pendingAdditionalSlots: 1 })
    ).resolves.toBeUndefined()
  })

  it('reports live peerBotConcurrency.occupiedSlots from orchestration.workerList for peer callers', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run_home_wl',
        conversationId: 'peerconv_home_wl',
        label: 'Home',
        botConcurrency: {
          botId: 'bot-alpha',
          botLabel: 'Alpha Bot',
          limit: 2,
          revision: 1
        }
      }
    })
    const scopedBotId = peerBotScopeId('fp-home-desktop', 'bot-alpha')
    const task1 = db.createTask({ runId: peerRun.run_id, taskTitle: 'w1', spec: 'w1' })
    const task2 = db.createTask({ runId: peerRun.run_id, taskTitle: 'w2', spec: 'w2' })
    db.createDispatchContext({
      taskId: task1.id,
      assigneeHandle: 'term-1',
      creator: { kind: 'system' },
      maxDepth: 2,
      botConcurrency: { botId: scopedBotId, limit: 2 }
    })
    db.createDispatchContext({
      taskId: task2.id,
      assigneeHandle: 'term-2',
      creator: { kind: 'system' },
      maxDepth: 2,
      botConcurrency: { botId: scopedBotId, limit: 2 }
    })

    // Simulate Home shrinking limit to 1 via admitPeerRun before workerList runs.
    db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run_home_wl',
        conversationId: 'peerconv_home_wl',
        label: 'Home',
        botConcurrency: {
          botId: 'bot-alpha',
          botLabel: 'Alpha Bot',
          limit: 1,
          revision: 2
        }
      }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList local path only accesses orchestration DB and fleet status helpers on runtime.
    const runtime = {
      getOrchestrationDb: () => db,
      getOrchestrationFleetAgentStatusSnapshot: () => [],
      sleptAgentHandleForPane: () => undefined,
      getTerminalStatuses: () => [],
      listAgentTerminals: async () => []
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for calling ORCHESTRATION_WORKER_LIST_METHOD directly.
    const ctx = {
      runtime,
      orchestrationCaller: peerCoordinatorCaller(peerRun)
    } as unknown as RpcContext
    const answer = await ORCHESTRATION_WORKER_LIST_METHOD.handler({ limit: 1 }, ctx)
    expect(answer).toMatchObject({
      peerBotConcurrency: { botId: 'bot-alpha', occupiedSlots: 2 }
    })
  })

  it('shrinks peer allowances and fails closed before orchestration.dispatch and automatic Run dispatch', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'dispatch paths shrink peer allowances',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 2
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_disp_remote_1',
      requestKey: 'req_disp_remote_1',
      dispatchId: 'ctx_disp_remote_1',
      botId: 'bot-alpha',
      settled: false
    })

    let peerReachable = true
    let shrinkCalls = 0
    const callServer = vi.fn<CallServerFn>().mockImplementation(async (_envId, method) => {
      if (method === 'orchestration.workerList') {
        shrinkCalls += 1
        if (!peerReachable) {
          throw new Error('peer offline')
        }
        return {
          workers: [],
          peerBotConcurrency: { botId: 'bot-alpha', occupiedSlots: 1 }
        }
      }
      return {}
    })
    const baseRuntime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)
    // Grant Server B allowance 2 (1 active + 1 free).
    await syncRemoteBotConcurrencyAllowances(baseRuntime, 'bot-alpha')
    expect(shrinkCalls).toBe(1)

    // Peer goes offline while holding allowance 2 -> both orchestration.dispatch and automatic Run
    // dispatch must fail closed without creating a Dispatch or changing Task status.
    peerReachable = false
    const manualTask = db.createTask({ runId: run.id, taskTitle: 'manual', spec: 'manual spec' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.dispatch test double provides only the runtime methods exercised before dispatch insertion.
    const rpcRuntime = {
      ...baseRuntime,
      getOrchestrationDispatchAuthority: () => null,
      getTerminalPaneKey: () => null,
      getNestedWorkerMaxDepth: () => 2,
      getTerminalOrchestrationCliTarget: () => ({}),
      getExternalConversationSeam: () => null,
      isTerminalRunningAgent: async () => true
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for calling orchestration.dispatch handler directly.
    const dispatchCtx = {
      runtime: rpcRuntime,
      orchestrationCaller: {
        address: formatOrcaSessionAddress(BOT_CHAT_SESSION),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: BOT_CHAT_SESSION,
        sessionId: BOT_CHAT_SESSION,
        workspaceId: 'ws-test'
      }
    } as unknown as RpcContext
    await expect(
      orchestrationDispatchMethod.handler(
        {
          task: manualTask.id,
          to: 'term-worker-1',
          from: BOT_CHAT_SESSION,
          inject: false,
          devMode: false,
          returnPreamble: false
        },
        dispatchCtx
      )
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
    expect(db.getTask(manualTask.id)?.status).toBe('ready')

    const autoTask = db.createTask({ runId: run.id, taskTitle: 'auto', spec: 'auto spec' })
    const coordRuntime: CoordinatorRuntime = {
      ...baseRuntime,
      sendTerminalAgentPrompt: vi.fn(async () => ({})),
      listTerminals: vi.fn(async () => ({ terminals: [] })),
      createTerminal: vi.fn(async () => ({ handle: 'term-auto', worktreeId: 'wt-1' })),
      waitForTerminal: vi.fn(async () => ({ handle: 'term-auto', condition: 'idle' })),
      probeWorktreeDrift: vi.fn(async () => null)
    }
    await expect(
      dispatchTaskToWorker({
        db,
        runtime: coordRuntime,
        task: autoTask,
        targetHandle: 'term-auto-1',
        baseDrift: null,
        coordinatorHandle: 'coord-1',
        worktree: undefined,
        onLog: () => undefined,
        onCircuitBroken: () => undefined,
        nestedWorkerMaxDepth: 2
      })
    ).rejects.toMatchObject({ code: BOT_WORKER_LIMIT_REACHED_CODE })
    expect(db.getTask(autoTask.id)?.status).toBe('ready')

    // Peer comes back online and confirms shrink to limit=1 with occupiedSlots=1 -> manual dispatch
    // succeeds and creates the local Dispatch (filling 2/2).
    peerReachable = true
    const result = await orchestrationDispatchMethod.handler(
      {
        task: manualTask.id,
        to: 'term-worker-1',
        from: BOT_CHAT_SESSION,
        inject: false,
        devMode: false,
        returnPreamble: false
      },
      dispatchCtx
    )
    expect(result).toMatchObject({ injected: false })
    expect(countOccupiedBotWorkerSlots(db, { botId: 'bot-alpha' })).toBe(2)
  })

  it('rechecks target authority after remote allowance wait and binds sendAgentTurn to the live process', async () => {
    const { db } = openDb()
    const run = db.createRun({
      objective: 'dispatch rechecks target after remote wait',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: BOT_CHAT_SESSION
    })
    const serverB = makeServer('env-b', 'Server B')
    const bot = makeBot({
      id: 'bot-alpha',
      chatSessionId: BOT_CHAT_SESSION,
      maxConcurrentWorkers: 2
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_recheck_remote_1',
      requestKey: 'req_recheck_remote_1',
      dispatchId: 'ctx_recheck_remote_1',
      botId: 'bot-alpha',
      settled: false
    })

    let liveAuthority = {
      ptyId: 'pty-old',
      paneKey: 'pane-1',
      processIncarnation: 'inc-old',
      launchTokenHash: null,
      hostScope: null
    }
    let agentRunning = true
    let onShrink: (() => void) | undefined
    const callServer = vi.fn<CallServerFn>().mockImplementation(async (_envId, method) => {
      if (method === 'orchestration.workerList') {
        onShrink?.()
        return {
          workers: [],
          peerBotConcurrency: { botId: 'bot-alpha', occupiedSlots: 1 }
        }
      }
      return {}
    })
    const baseRuntime = makeRuntime(db, [bot], { 'env-b': serverB }, callServer)
    await syncRemoteBotConcurrencyAllowances(baseRuntime, 'bot-alpha')

    const sendTerminalAgentPrompt = vi.fn(async () => ({}))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration.dispatch test double provides only the runtime methods exercised during injected dispatch.
    const rpcRuntime = {
      ...baseRuntime,
      getOrchestrationDispatchAuthority: (handle: string) =>
        handle === 'term-worker-1' ? liveAuthority : null,
      getTerminalPaneKey: (handle: string) =>
        handle === 'term-worker-1' ? liveAuthority.paneKey : null,
      getNestedWorkerMaxDepth: () => 2,
      getTerminalOrchestrationCliTarget: () => ({}),
      getExternalConversationSeam: () => null,
      isTerminalRunningAgent: async () => agentRunning,
      sendTerminalAgentPrompt
    } as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcContext for calling orchestration.dispatch handler directly.
    const dispatchCtx = {
      runtime: rpcRuntime,
      orchestrationCaller: {
        address: formatOrcaSessionAddress(BOT_CHAT_SESSION),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: BOT_CHAT_SESSION,
        sessionId: BOT_CHAT_SESSION,
        workspaceId: 'ws-test'
      }
    } as unknown as RpcContext

    // Case 1: Agent exits while remote allowance shrink is in flight -> dispatch refuses without
    // creating a Dispatch or writing to the bare shell.
    const task1 = db.createTask({ runId: run.id, taskTitle: 'exited', spec: 'exited spec' })
    onShrink = () => {
      agentRunning = false
    }
    await expect(
      orchestrationDispatchMethod.handler(
        {
          task: task1.id,
          to: 'term-worker-1',
          from: BOT_CHAT_SESSION,
          inject: true,
          devMode: false,
          returnPreamble: false
        },
        dispatchCtx
      )
    ).rejects.toMatchObject({ code: 'inject_rejected' })
    expect(db.getTask(task1.id)?.status).toBe('ready')
    expect(sendTerminalAgentPrompt).not.toHaveBeenCalled()

    // Re-expand Server B to allowance 2 so the next dispatch awaits a shrink again.
    onShrink = undefined
    await syncRemoteBotConcurrencyAllowances(baseRuntime, 'bot-alpha', { force: true })

    // Case 2: Terminal restarts into a new process while remote shrink is in flight -> dispatch
    // records the fresh incarnation and passes expectedBinding to sendTerminalAgentPrompt.
    agentRunning = true
    onShrink = () => {
      liveAuthority = {
        ptyId: 'pty-new',
        paneKey: 'pane-1',
        processIncarnation: 'inc-new',
        launchTokenHash: null,
        hostScope: null
      }
    }
    const task2 = db.createTask({ runId: run.id, taskTitle: 'restarted', spec: 'restarted spec' })
    const result = await orchestrationDispatchMethod.handler(
      {
        task: task2.id,
        to: 'term-worker-1',
        from: BOT_CHAT_SESSION,
        inject: true,
        devMode: false,
        returnPreamble: false
      },
      dispatchCtx
    )
    expect(result).toMatchObject({
      injected: true,
      dispatch: { process_incarnation: 'inc-new' }
    })
    expect(sendTerminalAgentPrompt).toHaveBeenCalledWith(
      'term-worker-1',
      expect.any(String),
      expect.objectContaining({
        expectedBinding: { ptyId: 'pty-new', processIncarnation: 'inc-new' }
      })
    )
  })
})
