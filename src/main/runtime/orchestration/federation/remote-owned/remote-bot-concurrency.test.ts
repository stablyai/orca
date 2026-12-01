import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot } from '../../../../../shared/bot-types'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { RemoteOwnedPeerRun } from '../../../../../shared/orchestration/remote-owned-wire'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext, RpcMethod, RpcRequest } from '../../../rpc/core'
import { OrchestrationDb } from '../../db/orchestration-db'
import { recordRemoteDispatchState } from '../../db/remote-owned/remote-dispatch-records'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { BOT_WORKER_LIMIT_REACHED_CODE } from '../../db/worker-dispatch/bot-worker-concurrency'
import {
  effectivePeerBotConcurrency,
  resolveBotConcurrencyPolicyById
} from './remote-bot-concurrency'
import { syncRemoteBotConcurrencyAllowances } from './remote-bot-concurrency-sync'
import type { RemoteOwnedRuntime } from './remote-owned-calls'
import { routeRemoteOwnedCall } from './remote-owned-route'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'

const orchestrationSendMethod = ORCHESTRATION_METHODS.find((m) => m.name === 'orchestration.send')!
const BOT_CHAT_SESSION = testOrcaSessionId('00000000-0000-4000-8000-0000000000bb')

const dirs: string[] = []
const dbs: OrchestrationDb[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) {
    db.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function openDb(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-remote-bot-concurrency-'))
  dirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  dbs.push(db)
  return db
}

function createRun(db: OrchestrationDb, objective: string) {
  return db.createRun({
    objective,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: BOT_CHAT_SESSION
  })
}

function startLocalWorker(
  db: OrchestrationDb,
  runId: string,
  spec: string,
  botConcurrency: { botId: string; botLabel: string; limit: number }
) {
  return db.createStartingWorkerDispatch({
    taskRunId: runId,
    taskSpec: spec,
    creator: { kind: 'session', orcaSessionId: BOT_CHAT_SESSION },
    maxDepth: 2,
    startOptions: {
      worktree: 'new',
      mode: { kind: 'structured-chat' },
      resolvedWorktreeId: null,
      name: null,
      repo: null,
      baseBranch: null,
      terminal: null,
      agent: 'codex',
      launch: { agent: 'codex', mode: { kind: 'structured-chat' }, source: 'default' },
      timeoutMs: 60_000,
      setup: 'run',
      setupSource: 'orchestration_default'
    },
    runtimeEpoch: 'epoch-1',
    botConcurrency
  })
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remote-bot-concurrency only reads runtime.bots.list().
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

function routeSend(runtime: RemoteOwnedRuntime, id: string, params: Record<string, unknown>) {
  const request: RpcRequest = { id, authToken: 'test-token', method: 'orchestration.send', params }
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

function seedRemoteDispatch(
  db: OrchestrationDb,
  args: {
    runId: string
    server: ReturnType<typeof makeServer>
    taskId: string
    requestKey: string
    dispatchId: string
    botId: string
    settled?: boolean
  }
) {
  const link = openRemoteRunLink(db, args.runId, args.server, () => {})
  reserveRemotePlacement(db, {
    link,
    taskId: args.taskId,
    requestKey: args.requestKey,
    creator: { kind: 'session', orcaSessionId: BOT_CHAT_SESSION },
    create: { spec: `remote task ${args.taskId}` },
    botConcurrency: { botId: args.botId }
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

describe('remote Bot concurrency enforcement and cross-host allowance propagation', () => {
  it('blocks orchestration.send follow-up to a settled remote worker before calling the server when Home is at limit', async () => {
    const db = openDb()
    const run = createRun(db, 'run-send-blocked')
    const serverB = makeServer('env-b', 'Server B')
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_r1',
      requestKey: 'req-r1',
      dispatchId: 'ctx_r1',
      botId: 'bot-alpha',
      settled: true
    })
    // Local worker fills the single shared slot (1/1).
    startLocalWorker(db, run.id, 'local active worker', {
      botId: 'bot-alpha',
      botLabel: 'Alpha Bot',
      limit: 1
    })

    const callServer = vi.fn<CallServerFn>()
    const runtime = makeRuntime(
      db,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      callServer
    )
    const params = { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_r1', message: 'follow up' }

    await expect(routeSend(runtime, 'rpc-1', params)).rejects.toMatchObject({
      code: BOT_WORKER_LIMIT_REACHED_CODE
    })
    expect(callServer).not.toHaveBeenCalled()
  })

  it('allows ordinary orchestration.send mail to an already-active remote worker even at limit', async () => {
    const db = openDb()
    const run = createRun(db, 'run-send-active')
    const serverB = makeServer('env-b', 'Server B')
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_r1',
      requestKey: 'req-r1',
      dispatchId: 'ctx_r1',
      botId: 'bot-alpha',
      settled: false
    })

    const callServer = vi.fn<CallServerFn>().mockResolvedValue({ delivered: true })
    const runtime = makeRuntime(
      db,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB },
      callServer
    )
    const params = { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_r1', message: 'status check' }

    const routed = await routeSend(runtime, 'rpc-2', params)
    expect(routed.handled).toBe(true)
    expect(callServer).toHaveBeenCalledTimes(1)
  })

  it('serializes concurrent remote orchestration.send follow-ups across servers with an in-flight slot hold', async () => {
    const db = openDb()
    const run = createRun(db, 'run-send-race')
    const serverB = makeServer('env-b', 'Server B')
    const serverC = makeServer('env-c', 'Server C')
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverB,
      taskId: 'task_rb',
      requestKey: 'req-rb',
      dispatchId: 'ctx_rb',
      botId: 'bot-alpha',
      settled: true
    })
    seedRemoteDispatch(db, {
      runId: run.id,
      server: serverC,
      taskId: 'task_rc',
      requestKey: 'req-rc',
      dispatchId: 'ctx_rc',
      botId: 'bot-alpha',
      settled: true
    })

    let resolveFirst!: (value: unknown) => void
    let markFirstSent!: () => void
    const firstSent = new Promise<void>((resolve) => {
      markFirstSent = resolve
    })
    const callServer = vi.fn<CallServerFn>((envId, method) => {
      if (envId === 'env-b' && method === 'orchestration.send') {
        markFirstSent()
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve({ workers: [] })
    })
    const runtime = makeRuntime(
      db,
      [makeBot({ maxConcurrentWorkers: 1 })],
      { 'env-b': serverB, 'env-c': serverC },
      callServer
    )

    const firstParams = { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_rb', message: 'follow up B' }
    const firstPromise = routeSend(runtime, 'rpc-b', firstParams)

    // Wait until Server B's orchestration.send is in flight with its durable hold active.
    await Promise.race([
      firstSent,
      firstPromise.then((res) => {
        throw new Error(
          `Expected first follow-up to stay in flight, settled with ${JSON.stringify(res)}`
        )
      })
    ])

    const secondParams = { from: BOT_CHAT_SESSION, to: 'dispatch:ctx_rc', message: 'follow up C' }
    await expect(routeSend(runtime, 'rpc-c', secondParams)).rejects.toMatchObject({
      code: BOT_WORKER_LIMIT_REACHED_CODE
    })

    resolveFirst({ dispatchId: 'ctx_rb_2', taskId: 'task_rb_2' })
    const routed = await firstPromise
    expect(routed.handled).toBe(true)
  })

  it('computes per-server effective allowance (including 0) and syncs open remote links when quota changes', async () => {
    const db = openDb()
    const run = createRun(db, 'run-allowance-sync')
    const serverB = makeServer('env-b', 'Server B')
    const serverC = makeServer('env-c', 'Server C')
    const bot = makeBot({ maxConcurrentWorkers: 2 })

    // 1 local worker + 1 active remote worker on Server B + 1 active remote worker on Server C.
    const local1 = startLocalWorker(db, run.id, 'local 1', {
      botId: 'bot-alpha',
      botLabel: 'Alpha Bot',
      limit: 3
    })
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

    const callServer = vi.fn<CallServerFn>().mockResolvedValue({ workers: [] })
    const runtime = makeRuntime(db, [bot], { 'env-b': serverB, 'env-c': serverC }, callServer)
    const policy = resolveBotConcurrencyPolicyById(runtime, db, 'bot-alpha')

    // For Server B: outside = local1 (1) + Server C (1) = 2 -> effective limit = max(0, 2 - 2) = 0.
    const forB = effectivePeerBotConcurrency(db, 'env-b', policy)
    expect(forB).toEqual({ botId: 'bot-alpha', botLabel: 'Alpha Bot', limit: 0 })
    expect(
      RemoteOwnedPeerRun.safeParse({
        runId: run.id,
        conversationId: 'peerconv_11111111-1111-4111-8111-111111111111',
        label: 'Home Desktop',
        botConcurrency: forB
      }).success
    ).toBe(true)

    // Sync sends limit: 0 (with a monotonic revision) to both Server B and Server C.
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')
    expect(callServer).toHaveBeenCalledTimes(2)
    const firstCallB = callServer.mock.calls.find(([envId]) => envId === 'env-b')
    const firstRevisionB = firstCallB?.[4]?.orchestrationPeerRun?.botConcurrency?.revision
    expect(typeof firstRevisionB).toBe('number')
    expect(callServer).toHaveBeenCalledWith(
      'env-b',
      'orchestration.workerList',
      { limit: 1 },
      5_000,
      expect.objectContaining({
        orchestrationPeerRun: expect.objectContaining({
          botConcurrency: expect.objectContaining({
            botId: 'bot-alpha',
            botLabel: 'Alpha Bot',
            limit: 0,
            revision: firstRevisionB
          })
        })
      }),
      expect.any(Object)
    )

    // Repeat sync with unchanged occupancy deduplicates to 0 network calls.
    callServer.mockClear()
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')
    expect(callServer).not.toHaveBeenCalled()

    // Settling local1 raises each server's allowance from 0 -> 1 (1 active on B + 1 active on C = 2).
    db.markWorkerDispatchReady(local1.dispatch.id)
    db.settleWorkerReport({
      taskId: local1.task.id,
      dispatchId: local1.dispatch.id,
      outcome: 'succeeded',
      result: 'done'
    })
    await syncRemoteBotConcurrencyAllowances(runtime, 'bot-alpha')
    expect(callServer).toHaveBeenCalledTimes(2)
    const secondCallB = callServer.mock.calls.find(([envId]) => envId === 'env-b')
    const secondRevisionB = secondCallB?.[4]?.orchestrationPeerRun?.botConcurrency?.revision
    expect(typeof secondRevisionB).toBe('number')
    expect(secondRevisionB).toBeGreaterThan(firstRevisionB!)
    for (const envId of ['env-b', 'env-c'] as const) {
      expect(callServer).toHaveBeenCalledWith(
        envId,
        'orchestration.workerList',
        { limit: 1 },
        5_000,
        expect.objectContaining({
          orchestrationPeerRun: expect.objectContaining({
            botConcurrency: expect.objectContaining({
              botId: 'bot-alpha',
              botLabel: 'Alpha Bot',
              limit: 1,
              revision: expect.any(Number)
            })
          })
        }),
        expect.any(Object)
      )
    }
  })
})
