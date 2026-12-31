import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  captureRpcDispatchObserver,
  captureRpcDispatchScope,
  observeRpcDispatch,
  type RpcDispatchObservation
} from '#shared/remote-runtime/requests/remote-runtime-dispatch-observation'
import { sendSharedControlRequestInParts } from '#shared/remote-runtime/requests/runtime-rpc-staged-reply-adapter'
import type { SharedControlRawRequest } from '#shared/remote-runtime/control/remote-runtime-shared-control-types'
import { RuntimeRpcCallQueuePool } from '#shared/remote-runtime/rpc/runtime-rpc-call-queue'
import * as staged from '#shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  beginTrackedRpcCall,
  isOpaqueRpcRequestId,
  resetSlowRpcTraceStateForTests,
  SLOW_RPC_THRESHOLD_MS
} from '../../observability/slow-rpc-trace'
import { setActiveSink } from '../../observability/tracer'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import type { WorkerRequestTransport } from '../../worker-threads/worker-thread-transport'
import { defineMethod, type RpcResponse } from './core'
import { RpcDispatcher } from './dispatcher'
import { errorResponse, successResponse } from './responses/rpc-response'
import { RuntimeRpcStagedReplies } from './server/runtime-rpc-staged-replies'
import { limitRuntimeRpcReplySize } from './server/runtime-rpc-reply-size-limit'
import * as z from 'zod'

type SpanRecord = {
  name: string
  kind: string
  attributes: Record<string, unknown>
}

function isSpanRecord(value: unknown): value is SpanRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    'attributes' in value &&
    typeof value.attributes === 'object' &&
    value.attributes !== null
  )
}

function captureSpans(): SpanRecord[] {
  const spans: SpanRecord[] = []
  setActiveSink({
    push(record: unknown) {
      if (isSpanRecord(record)) {
        spans.push(record)
      }
    },
    flush() {},
    close() {}
  })
  return spans
}

const VALID_ID_A = '7f3c9d1a-4b2e-4f8a-9c11-2e6a8d0b5142'
const VALID_ID_B = '9a12b4c0-1122-4334-8556-778899aabbcc'

function makeFakeWorker(
  onPost: (req: { id: number }, emit: (res: { id: number }) => void) => void
) {
  const emitter = new EventEmitter()
  const transport: WorkerRequestTransport = {
    unref: () => {},
    postMessage: (msg: unknown) => {
      if (typeof msg === 'object' && msg !== null && 'id' in msg && typeof msg.id === 'number') {
        onPost({ id: msg.id }, (res) => emitter.emit('message', res))
      }
    },
    terminate: () => Promise.resolve(0),
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
    removeAllListeners: () => emitter.removeAllListeners()
  }
  return transport
}

const noClientBrowserPages = {
  browserRpcRouting: {
    routeToClientPages: async () => ({ handled: false as const }),
    routeToDesktopBridge: async () => ({ handled: false as const })
  }
}

function makeDispatcher(methods: ReturnType<typeof defineMethod>[]) {
  return new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime fake for unary dispatch timing tests.
    runtime: {
      parts: {
        host: { getRuntimeId: () => 'rt-1' },
        browser: noClientBrowserPages
      }
    } as never,
    methods
  })
}

afterEach(() => {
  setActiveSink(null)
  resetSlowRpcTraceStateForTests()
  vi.restoreAllMocks()
})

describe('slow-rpc timing and dispatch observation', () => {
  it('isolates queued calls pumped from another completion, preserves captured shared-socket observers, and ignores late marks', async () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const pool = new RuntimeRpcCallQueuePool(1)
    const obsA: RpcDispatchObservation = { method: 'bots.chat.open', settled: false }
    const obsB: RpcDispatchObservation = { method: 'bots.chat.open', settled: false }
    let releaseA!: () => void
    let lateMarkA!: (method: string, id: string) => void
    let capturedMarkB!: (method: string, id: string) => void
    const outsideAls = new AsyncLocalStorage<string>()

    const callA = observeRpcDispatch(obsA, async () => {
      const scope = captureRpcDispatchScope()!
      return pool.enqueue(
        'env-1',
        'bots.chat.open',
        scope.wrapQueued(async () => {
          lateMarkA = captureRpcDispatchObserver()!
          lateMarkA('bots.chat.open', VALID_ID_A)
          await new Promise<void>((r) => {
            releaseA = r
          })
          return 'A'
        })
      )
    })

    // Queue B behind A while A holds the single slot.
    now = 1_100
    const callB = observeRpcDispatch(obsB, async () => {
      const scope = captureRpcDispatchScope()!
      return pool.enqueue(
        'env-1',
        'bots.chat.open',
        scope.wrapQueued(async () => {
          // Capture observer at call entry, then invoke from an unrelated callback (simulating shared ws.on('message')).
          capturedMarkB = captureRpcDispatchObserver()!
          now = 3_400
          outsideAls.run('shared-socket-callback', () => {
            capturedMarkB('bots.chat.open', VALID_ID_B)
          })
          return 'B'
        })
      )
    })

    // Complete A at t=3_300 -> queue pumps B inside A's completion!
    now = 3_300
    releaseA()
    expect(await callA).toBe('A')
    expect(await callB).toBe('B')

    // Late mark after A settled must be ignored.
    now = 9_999
    lateMarkA('bots.chat.open', VALID_ID_B)

    expect(obsA.requestId).toBe(VALID_ID_A)
    expect(obsA.sentAt).toBe(1_000)
    expect(obsB.queuedAt).toBe(1_100)
    expect(obsB.dequeuedAt).toBe(3_300)
    expect(obsB.sentAt).toBe(3_400)
    expect(obsB.requestId).toBe(VALID_ID_B)
  })

  it('does not mix attempts on older-peer wrapper fallback or staged reply part reads', async () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    // 1. Older peer rejects rpc.callInParts (attempt 1) and accepts plain method (attempt 2).
    const obsFallback: RpcDispatchObservation = { method: 'bots.items.owner.show', settled: false }
    const callerDispatched = vi.fn()
    const rawOld: SharedControlRawRequest = async (method, _p, _t, _e, _s, send) => {
      const mark = captureRpcDispatchObserver()
      send?.beforeSend?.()
      if (method === staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
        now = 1_200
        mark?.(method, VALID_ID_A)
        send?.onDispatched?.()
        now = 1_300
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns dynamically typed RPC failure.
        return errorResponse(
          VALID_ID_A,
          { runtimeId: 'rt-1' },
          'method_not_found',
          `Unknown method: ${staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD}`
        ) as never
      }
      now = 2_000
      mark?.(method, VALID_ID_B)
      send?.onDispatched?.()
      now = 4_500
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub returns dynamically typed RPC success.
      return successResponse(VALID_ID_B, { runtimeId: 'rt-1' }, { ok: 1 }) as never
    }
    const resFallback = await observeRpcDispatch(obsFallback, () =>
      sendSharedControlRequestInParts(
        {},
        rawOld,
        () => () => {},
        {},
        'bots.items.owner.show',
        {},
        15_000,
        undefined,
        undefined,
        { onDispatched: callerDispatched }
      )
    )
    expect(resFallback.id).toBe(VALID_ID_B)
    expect(obsFallback.requestId).toBe(VALID_ID_B)
    expect(obsFallback.sentAt).toBe(2_000)
    expect(callerDispatched).toHaveBeenCalledTimes(1)

    // 2. Staged reply keeps attempt 1's ID and send time across part reads.
    const replies = new RuntimeRpcStagedReplies(() => 'rt-1')
    const big = { text: 'x'.repeat(5 * 1024 * 1024) }
    const obsStaged: RpcDispatchObservation = { method: 'bots.items.owner.show', settled: false }
    let partSeq = 0
    const rawStaged: SharedControlRawRequest = async (method, params, _t, _e, _s, send) => {
      const mark = captureRpcDispatchObserver()
      send?.beforeSend?.()
      const id =
        method === staged.RUNTIME_RPC_CALL_IN_PARTS_METHOD
          ? VALID_ID_A
          : `00000000-0000-4000-8000-${String(++partSeq).padStart(12, '0')}`
      now += 100
      mark?.(method, id)
      send?.onDispatched?.()
      let out = ''
      const req = { id, authToken: '', method, params }
      const admitted = replies.admit(req, JSON.stringify(req), 'dev-1', (r) => void (out = r))
      if (admitted) {
        limitRuntimeRpcReplySize(
          admitted.request.id,
          (r) => void (out = r),
          (rid, code, message) => errorResponse(rid, { runtimeId: 'rt-1' }, code, message),
          admitted.stager(undefined, false, undefined, { readyState: 1 })
        )(JSON.stringify(successResponse(admitted.request.id, { runtimeId: 'rt-1' }, big)))
      }
      return JSON.parse(out)
    }
    now = 5_000
    const resStaged = await observeRpcDispatch(obsStaged, () =>
      sendSharedControlRequestInParts(
        {},
        rawStaged,
        () => () => {},
        {},
        'bots.items.owner.show',
        {},
        15_000
      )
    )
    expect(resStaged.ok).toBe(true)
    expect(resStaged.id).toBe(VALID_ID_A)
    expect(obsStaged.requestId).toBe(VALID_ID_A)
    expect(obsStaged.sentAt).toBe(5_100)
    expect(partSeq).toBeGreaterThan(1)
  })

  it('drops malformed request IDs and keeps valid opaque IDs', () => {
    const spans = captureSpans()
    let now = 1_000
    for (const bad of [
      'req-1',
      'desktop-ipc',
      '../../etc/passwd',
      'Bearer secret',
      'a'.repeat(65)
    ]) {
      expect(isOpaqueRpcRequestId(bad)).toBe(false)
      const finish = beginTrackedRpcCall(
        { scope: 'remote-server', method: 'test.badId', requestId: bad },
        () => now
      )
      now += SLOW_RPC_THRESHOLD_MS + 10
      finish('ok')
      expect(spans.at(-1)?.attributes['rpc.request_id']).toBeUndefined()
    }
    expect(isOpaqueRpcRequestId(VALID_ID_A)).toBe(true)
    const finish = beginTrackedRpcCall(
      { scope: 'remote-server', method: 'test.goodId', requestId: VALID_ID_A },
      () => now
    )
    now += SLOW_RPC_THRESHOLD_MS + 10
    finish('ok')
    expect(spans.at(-1)?.attributes['rpc.request_id']).toBe(VALID_ID_A)
  })

  it('attributes admission, handler, worker-pool, and reply-write waits to the right server fields and matches by ID', async () => {
    const spans = captureSpans()
    let now = 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    let releaseFirstWorker!: () => void
    let workerQueued!: () => void
    const workerQueuedReady = new Promise<void>((r) => {
      workerQueued = r
    })
    const queue = new WorkerThreadRequestQueue<{ id: number }, { id: number }>({
      name: 'test-pool',
      factory: () =>
        makeFakeWorker((req, emit) => {
          if (req.id === 1) {
            releaseFirstWorker = () => emit({ id: req.id })
          } else {
            now += 20
            emit({ id: req.id })
          }
        }),
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 3,
      createUnavailableError: (m) => new Error(m),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (c) => `exit ${c}`,
      describeCrashLoop: (m) => m,
      onUnavailable: () => {}
    })

    const methods = [
      defineMethod({
        name: 'test.fast',
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: z.object({}),
        handler: async () => {
          now += 15
          return { ok: true }
        }
      }),
      defineMethod({
        name: 'test.slowHandler',
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: z.object({}),
        handler: async () => {
          now += 2_200
          return { ok: true }
        }
      }),
      defineMethod({
        name: 'test.workerRead',
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: z.object({}),
        handler: async () => {
          const pending = queue.dispatch((id) => ({ id }), 10_000)
          workerQueued()
          await pending
          return { ok: true }
        }
      })
    ]
    const dispatcher = makeDispatcher(methods)
    const replies: RpcResponse[] = []

    // 1. Slow admission (receivedAt 2,300 ms before dispatch starts).
    now = 12_300
    await dispatcher.dispatchStreamingObjects(
      { id: VALID_ID_A, authToken: 't', method: 'test.fast', params: {} },
      (r) => {
        now += 5
        replies.push(r)
      },
      { receivedAt: 10_000 }
    )
    expect(spans.at(-1)?.attributes).toMatchObject({
      'rpc.scope': 'remote-server',
      'rpc.method': 'test.fast',
      'rpc.request_id': VALID_ID_A,
      'rpc.admit_ms': 2_300,
      'rpc.handler_ms': 15,
      'rpc.reply_write_ms': 5
    })
    expect(spans.at(-1)?.attributes['rpc.worker_wait_ms']).toBeUndefined()

    // 2. Slow handler (no worker wait).
    now = 20_000
    await dispatcher.dispatchStreamingObjects(
      { id: VALID_ID_B, authToken: 't', method: 'test.slowHandler', params: {} },
      (r) => replies.push(r),
      { receivedAt: 20_000 }
    )
    expect(spans.at(-1)?.attributes).toMatchObject({
      'rpc.method': 'test.slowHandler',
      'rpc.request_id': VALID_ID_B,
      'rpc.admit_ms': 0,
      'rpc.handler_ms': 2_200
    })
    expect(spans.at(-1)?.attributes['rpc.worker_wait_ms']).toBeUndefined()

    // 3. Busy worker pool: hold worker with job 1, queue RPC job 2 for 2,400 ms, then release job 1.
    now = 30_000
    const blocker = queue.dispatch((id) => ({ id }), 10_000)
    const queuedRpc = dispatcher.dispatchStreamingObjects(
      { id: VALID_ID_A, authToken: 't', method: 'test.workerRead', params: {} },
      (r) => replies.push(r),
      { receivedAt: 30_000 }
    )
    await workerQueuedReady
    now = 32_400
    releaseFirstWorker()
    await Promise.all([blocker, queuedRpc])
    expect(spans.at(-1)?.attributes).toMatchObject({
      'rpc.method': 'test.workerRead',
      'rpc.request_id': VALID_ID_A,
      'rpc.admit_ms': 0,
      'rpc.worker_wait_ms': 2_400,
      'rpc.handler_ms': 2_420
    })

    // 4. Slow reply write (reply serialization/socket write takes 2,100 ms).
    now = 40_000
    await dispatcher.dispatchStreamingObjects(
      { id: VALID_ID_B, authToken: 't', method: 'test.fast', params: {} },
      (r) => {
        now += 2_100
        replies.push(r)
      },
      { receivedAt: 40_000 }
    )
    expect(spans.at(-1)?.attributes).toMatchObject({
      'rpc.method': 'test.fast',
      'rpc.request_id': VALID_ID_B,
      'rpc.handler_ms': 15,
      'rpc.reply_write_ms': 2_100
    })
    queue.dispose()
  })
})
