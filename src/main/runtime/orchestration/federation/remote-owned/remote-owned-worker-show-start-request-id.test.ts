import { afterEach, describe, expect, it } from 'vitest'
import { ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../../db/remote-owned/remote-placements'
import {
  getRemoteDispatch,
  recordRemoteDispatchState
} from '../../db/remote-owned/remote-dispatch-records'
import { openRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import { OrchestrationError } from '../../orchestration-error'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  eraseRpcMethods,
  isStreamingMethod,
  type RpcContext,
  type RpcMethod
} from '../../../rpc/core'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import type { OrchestrationWorkerServer } from '../environment-transport'
import { routeRemoteOwnedCall } from './remote-owned-route'
import { remoteForwardRequestId } from './remote-owned-calls'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_g16',
  name: 'g16',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}
const CALLER_SESSION = testOrcaSessionId('paired-caller')
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
})

function findMethod(name: string): RpcMethod {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find((candidate) => candidate.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`Expected plain RPC method ${name}`)
  }
  return method
}

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected object, got ${typeof value}`)
  }
  return Object.fromEntries(Object.entries(value))
}

function expectString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string, got ${typeof value}`)
  }
  return value
}

function createPairedHarness(
  onServerCall: (
    method: string,
    params: unknown,
    opts?: { orchestrationRequestId?: string }
  ) => Promise<unknown>
) {
  const db = new OrchestrationDb(':memory:')
  cleanups.push(() => db.close())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remote-owned routing reads only these runtime hooks in unit tests.
  const runtime = {
    getOrchestrationDb: () => db,
    resolveOrchestrationWorkerServer: async () => SERVER,
    getOrchestrationWorkerServerStatus: async () => ({
      connected: true,
      capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY]
    }),
    getPeerServerAnswerStatus: () => ({ answeredAt: Date.now() }),
    getRuntimeId: () => 'runtime_home',
    readMachineName: () => 'home',
    notifyMessageArrived: () => {},
    ensureOrchestrationFederationRelay: () => {},
    getTerminalPaneKey: () => null,
    getExternalConversationSeam: () => null,
    getAgentSession: () => null,
    bots: undefined,
    callOrchestrationWorkerServer: async (
      _environmentId: string,
      method: string,
      params: unknown,
      _timeoutMs?: number,
      opts?: { orchestrationRequestId?: string }
    ) => await onServerCall(method, params, opts)
  } as unknown as OrcaRuntimeService
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session caller identity for paired routing tests.
  const ctx = {
    runtime,
    orchestrationCaller: {
      orcaSessionId: CALLER_SESSION,
      sessionId: CALLER_SESSION,
      workspaceId: 'repo::/home',
      address: `orca_session_id:${CALLER_SESSION}`,
      terminalHandle: null,
      paneKey: null
    }
  } as unknown as RpcContext

  const route = async (
    methodName: string,
    params: Record<string, unknown>,
    orchestrationRequestId?: string
  ) => {
    const method = findMethod(methodName)
    const parsed = method.params ? method.params.parse(params) : params
    const routed = await routeRemoteOwnedCall(
      runtime,
      method,
      {
        id: `req_${methodName}`,
        authToken: 'test-token',
        method: methodName,
        params,
        ...(orchestrationRequestId ? { orchestrationRequestId } : {})
      },
      parsed,
      ctx
    )
    if (!routed.handled) {
      throw new Error(`Expected ${methodName} to be handled by routeRemoteOwnedCall`)
    }
    return expectRecord(routed.result)
  }

  return { db, runtime, ctx, route }
}

describe('paired-server remote-owned worker-show exposes original caller request ID (#35691)', () => {
  it('recovers --on worker-start after a lost reply when the queue imports start_unknown, without double-scoping request-show --on', async () => {
    const originalRequestId = 'req_paired_start_lost_reply_1'
    const expectedForwardKey = remoteForwardRequestId(
      `session:${CALLER_SESSION}`,
      originalRequestId
    )
    const serverReceipts = new Map<string, Record<string, unknown>>()
    const serverCalls: { method: string; params: unknown; requestId?: string }[] = []

    const { db, route } = createPairedHarness(async (method, params, opts) => {
      if (method === 'status.get') {
        return { capabilities: [ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY] }
      }
      serverCalls.push({ method, params, requestId: opts?.orchestrationRequestId })
      if (method === 'orchestration.workerStart') {
        const forwardedId = expectString(opts?.orchestrationRequestId)
        const startParams = expectRecord(params)
        serverReceipts.set(forwardedId, {
          requestId: forwardedId,
          state: 'completed',
          method: 'orchestration.workerStart',
          receipt: {
            dispatchId: 'ctx_remote_start_unknown_1',
            taskId: startParams.adoptTaskId,
            state: 'outcome_unknown',
            mutation: { requestId: forwardedId }
          }
        })
        // Simulate a lost reply after the server accepted and persisted the start.
        throw new OrchestrationError('operation_unknown', 'Connection dropped before reply.')
      }
      if (method === 'orchestration.requestShow') {
        const queriedKey = expectString(expectRecord(params).request)
        const stored = serverReceipts.get(queriedKey)
        if (!stored) {
          return { requestId: queriedKey, state: 'absent' }
        }
        return stored
      }
      throw new Error(`Unexpected server RPC ${method}`)
    })

    const runId = db.createRun({
      objective: 'paired start recovery',
      coordinatorHandle: `orca_session_id:${CALLER_SESSION}`,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: CALLER_SESSION
    }).id

    await expect(
      route(
        'orchestration.workerStart',
        {
          from: `orca_session_id:${CALLER_SESSION}`,
          on: SERVER.name,
          run: runId,
          worktree: 'current',
          spec: 'Investigate paired start_unknown'
        },
        originalRequestId
      )
    ).rejects.toThrow('Connection dropped before reply.')

    expect(serverCalls[0]?.requestId).toBe(expectedForwardKey)

    // Queue arrives on home with the server's start_unknown state even though the reply was lost.
    const link = openRemoteRunLink(db, runId, SERVER)
    const placementTaskId = expectString(expectRecord(serverCalls[0]?.params).adoptTaskId)
    adoptRemoteAttempt(db, link, {
      taskId: placementTaskId,
      dispatchId: 'ctx_remote_start_unknown_1',
      agent: 'claude'
    })
    recordRemoteDispatchState(db, 'ctx_remote_start_unknown_1', {
      status: 'pending',
      worker_state: 'start_unknown',
      last_failure: 'Turn start was not observed.',
      agent: 'claude'
    })

    // worker-show returns the original unscoped caller ID, never forward.key.
    const shown = await route('orchestration.workerShow', {
      dispatch: 'ctx_remote_start_unknown_1'
    })
    const shownWorker = expectRecord(shown.worker)
    expect(shownWorker.state).toBe('start_unknown')
    expect(shownWorker.requestId).toBe(originalRequestId)
    expect(shownWorker.requestId).not.toBe(expectedForwardKey)

    // Joining via request-show --on scopes originalRequestId once to expectedForwardKey and finds the receipt.
    const receipt = await route('orchestration.requestShow', {
      on: SERVER.name,
      request: expectString(shownWorker.requestId)
    })
    expect(serverCalls[1]).toMatchObject({
      method: 'orchestration.requestShow',
      params: { request: expectedForwardKey }
    })
    expect(receipt).toMatchObject({
      requestId: originalRequestId,
      state: 'completed',
      method: 'orchestration.workerStart',
      receipt: {
        dispatchId: 'ctx_remote_start_unknown_1',
        state: 'outcome_unknown',
        mutation: { requestId: originalRequestId }
      }
    })
  })

  it('persists the original caller request ID for forwarded send follow-ups even when the queue arrives before the reply', async () => {
    const initialRequestId = 'req_paired_initial_1'
    const followUpRequestId = 'req_paired_followup_1'
    const expectedFollowUpForwardKey = remoteForwardRequestId(
      `session:${CALLER_SESSION}`,
      followUpRequestId
    )
    const serverReceipts = new Map<string, Record<string, unknown>>()

    const { db, route } = createPairedHarness(async (method, params, opts) => {
      if (method === 'orchestration.send') {
        const forwardedId = expectString(opts?.orchestrationRequestId)
        serverReceipts.set(forwardedId, {
          requestId: forwardedId,
          state: 'completed',
          method: 'orchestration.send',
          receipt: {
            dispatchId: 'ctx_remote_followup_1',
            taskId: 'task_remote_followup_1',
            state: 'outcome_unknown',
            mutation: { requestId: forwardedId }
          }
        })
        return {
          dispatchId: 'ctx_remote_followup_1',
          taskId: 'task_remote_followup_1',
          state: 'outcome_unknown',
          effects: [{ kind: 'worktree', action: 'reused', id: 'repo::/first' }]
        }
      }
      if (method === 'orchestration.requestShow') {
        const queriedKey = expectString(expectRecord(params).request)
        return serverReceipts.get(queriedKey) ?? { requestId: queriedKey, state: 'absent' }
      }
      throw new Error(`Unexpected server RPC ${method}`)
    })

    const runId = db.createRun({
      objective: 'paired follow-up recovery',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, SERVER)
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_initial_0001',
      requestKey: remoteForwardRequestId(`session:${CALLER_SESSION}`, initialRequestId),
      startRequestId: initialRequestId,
      create: { spec: 'initial work' },
      creator: { kind: 'session', orcaSessionId: CALLER_SESSION }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_initial_0001',
      dispatchId: 'ctx_remote_initial_1',
      requestKey: remoteForwardRequestId(`session:${CALLER_SESSION}`, initialRequestId),
      startRequestId: initialRequestId,
      peerRunId: 'run_peer'
    })

    // Queue imports the follow-up dispatch before the forwarded send reply arrives.
    adoptRemoteAttempt(db, link, {
      taskId: 'task_remote_followup_1',
      dispatchId: 'ctx_remote_followup_1',
      earlierDispatchId: 'ctx_remote_initial_1'
    })
    recordRemoteDispatchState(db, 'ctx_remote_followup_1', {
      status: 'pending',
      worker_state: 'start_unknown',
      last_failure: 'Turn start was not observed.',
      agent: 'claude'
    })

    await route(
      'orchestration.send',
      {
        from: `orca_session_id:${CALLER_SESSION}`,
        to: 'dispatch:ctx_remote_initial_1',
        subject: 'follow-up',
        body: 'continue the work',
        type: 'dispatch'
      },
      followUpRequestId
    )

    expect(getRemoteDispatch(db, 'ctx_remote_followup_1')?.start_request_id).toBe(followUpRequestId)
    // Original dispatch keeps its own request ID and is never overwritten by the follow-up.
    expect(getRemoteDispatch(db, 'ctx_remote_initial_1')?.start_request_id).toBe(initialRequestId)

    const shown = await route('orchestration.workerShow', {
      dispatch: 'ctx_remote_followup_1'
    })
    const shownWorker = expectRecord(shown.worker)
    expect(shownWorker.state).toBe('start_unknown')
    expect(shownWorker.requestId).toBe(followUpRequestId)
    expect(shownWorker.requestId).not.toBe(expectedFollowUpForwardKey)

    const receipt = await route('orchestration.requestShow', {
      on: SERVER.name,
      request: expectString(shownWorker.requestId)
    })
    expect(receipt).toMatchObject({
      requestId: followUpRequestId,
      state: 'completed',
      method: 'orchestration.send',
      receipt: {
        dispatchId: 'ctx_remote_followup_1',
        state: 'outcome_unknown',
        mutation: { requestId: followUpRequestId }
      }
    })
  })
})
