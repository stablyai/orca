import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  beginTrackedRpcCall,
  MAX_SLOW_RPC_RATE_LIMIT_ENTRIES,
  resetSlowRpcTraceStateForTests,
  SLOW_RPC_RATE_LIMIT_MS,
  SLOW_RPC_THRESHOLD_MS
} from './slow-rpc-trace'
import { setActiveSink, type TracerSink } from './tracer'

describe('slow-rpc-trace', () => {
  const spans: unknown[] = []
  const sink: TracerSink = {
    push(record: unknown) {
      spans.push(record)
    },
    flush() {},
    close() {}
  }

  beforeEach(() => {
    spans.length = 0
    resetSlowRpcTraceStateForTests()
    setActiveSink(sink)
  })

  afterEach(() => {
    setActiveSink(null)
    resetSlowRpcTraceStateForTests()
  })

  it('ignores fast calls and emits runtime.rpc.slow at or above threshold with per-method rate limiting', () => {
    let now = 1_000
    const clock = () => now

    const finishFast = beginTrackedRpcCall(
      { scope: 'remote', method: 'git.status', environmentId: 'env-1' },
      clock
    )
    now += SLOW_RPC_THRESHOLD_MS - 1
    finishFast('ok')
    expect(spans).toHaveLength(0)

    const finishSlow1 = beginTrackedRpcCall(
      { scope: 'remote', method: 'git.status', environmentId: 'env-1' },
      clock
    )
    now += SLOW_RPC_THRESHOLD_MS + 250
    finishSlow1('ok')
    expect(spans).toHaveLength(1)
    expect(spans[0]).toMatchObject({
      name: 'runtime.rpc.slow',
      kind: 'client',
      attributes: {
        'rpc.scope': 'remote',
        'rpc.method': 'git.status',
        'rpc.duration_ms': 2_250,
        'rpc.outcome': 'ok',
        environmentId: 'env-1'
      }
    })

    // Within 15 s window, same (scope, method) is suppressed; different scope is independent.
    const finishSuppressed = beginTrackedRpcCall(
      { scope: 'remote', method: 'git.status', environmentId: 'env-1' },
      clock
    )
    now += 2_500
    finishSuppressed('error')
    expect(spans).toHaveLength(1)

    const finishLocal = beginTrackedRpcCall({ scope: 'local', method: 'git.status' }, clock)
    now += 2_100
    finishLocal('aborted')
    expect(spans).toHaveLength(2)
    expect(spans[1]).toMatchObject({
      name: 'runtime.rpc.slow',
      kind: 'server',
      attributes: {
        'rpc.scope': 'local',
        'rpc.method': 'git.status',
        'rpc.duration_ms': 2_100,
        'rpc.outcome': 'aborted'
      }
    })

    // After 15 s window elapses, next slow remote call reports suppressedCount=1.
    now += SLOW_RPC_RATE_LIMIT_MS
    const finishAfterWindow = beginTrackedRpcCall(
      { scope: 'remote', method: 'git.status', environmentId: 'env-1' },
      clock
    )
    now += 3_000
    finishAfterWindow('ok')
    expect(spans).toHaveLength(3)
    expect(spans[2]).toMatchObject({
      attributes: {
        'rpc.scope': 'remote',
        'rpc.method': 'git.status',
        'rpc.duration_ms': 3_000,
        suppressedCount: 1
      }
    })
  })

  it('evicts the oldest rate-limit entry when more than 64 distinct methods exceed threshold', () => {
    let now = 0
    const clock = () => now

    for (let i = 0; i < MAX_SLOW_RPC_RATE_LIMIT_ENTRIES + 1; i++) {
      const finish = beginTrackedRpcCall({ scope: 'local', method: `m.${i}` }, clock)
      now += SLOW_RPC_THRESHOLD_MS
      finish('ok')
    }
    expect(spans).toHaveLength(MAX_SLOW_RPC_RATE_LIMIT_ENTRIES + 1)

    // m.0 was evicted when m.64 was inserted, so it can emit again immediately without waiting 15 s.
    now = 1_000
    const finishM0 = beginTrackedRpcCall({ scope: 'local', method: 'm.0' }, clock)
    now += SLOW_RPC_THRESHOLD_MS
    finishM0('ok')
    expect(spans).toHaveLength(MAX_SLOW_RPC_RATE_LIMIT_ENTRIES + 2)
  })

  it('counts waits as slow only past the wait they requested', () => {
    let now = 0
    const clock = () => now
    const params = { waitMs: 20_000 }
    const finishPoll = beginTrackedRpcCall(
      { scope: 'remote', method: 'orchestration.peerMailPull', params },
      clock
    )
    now += 20_000 + SLOW_RPC_THRESHOLD_MS - 1
    finishPoll('ok')
    expect(spans).toHaveLength(0)

    const finishStuck = beginTrackedRpcCall(
      { scope: 'local', method: 'terminal.wait', params: { timeoutMs: 5_000 } },
      clock
    )
    now += 5_000 + SLOW_RPC_THRESHOLD_MS
    finishStuck('ok')
    expect(spans).toHaveLength(1)

    const finishOpenWait = beginTrackedRpcCall(
      { scope: 'local', method: 'orchestration.check', params: { wait: true } },
      clock
    )
    now += 600_000
    finishOpenWait('ok')
    expect(spans).toHaveLength(1)
  })
})
