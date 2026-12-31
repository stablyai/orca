import { afterEach, describe, expect, it } from 'vitest'
import {
  beginTrackedRpcCall,
  MAX_SLOW_RPC_GLOBAL_PER_WINDOW,
  MAX_SLOW_RPC_PER_METHOD_PER_WINDOW,
  resetSlowRpcTraceStateForTests,
  SLOW_RPC_RATE_LIMIT_MS,
  SLOW_RPC_THRESHOLD_MS
} from './slow-rpc-trace'
import { setActiveSink } from './tracer'

type SpanRecord = {
  name: string
  attributes: Record<string, unknown>
}

function isSpanRecord(value: unknown): value is SpanRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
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

afterEach(() => {
  setActiveSink(null)
  resetSlowRpcTraceStateForTests()
})

describe('slow-rpc-trace burst cap', () => {
  it('keeps a burst of 36 slow requests across methods and enforces per-method and global caps', () => {
    const spans = captureSpans()
    let now = 1_000
    const emitSlowAt = (method: string, endAt: number) => {
      now = endAt - (SLOW_RPC_THRESHOLD_MS + 10)
      const finish = beginTrackedRpcCall({ scope: 'remote', method }, () => now)
      now = endAt
      finish('ok')
    }

    // 6 methods x 6 concurrent slow calls finishing inside one 15 s window -> all 36 kept.
    let endAt = 5_000
    for (let m = 0; m < 6; m++) {
      for (let i = 0; i < 6; i++) {
        emitSlowAt(`burst.method.${m}`, endAt)
        endAt += 10
      }
    }
    expect(spans).toHaveLength(36)

    // Per-method cap: 6 more calls on burst.method.0 in the same 15 s window only admit 2 (total 8).
    for (let i = 0; i < 6; i++) {
      emitSlowAt('burst.method.0', endAt)
      endAt += 10
    }
    const method0 = spans.filter((s) => s.attributes['rpc.method'] === 'burst.method.0')
    expect(method0).toHaveLength(MAX_SLOW_RPC_PER_METHOD_PER_WINDOW)

    // Next call after the 15 s window carries suppressedCount: 4 for burst.method.0.
    emitSlowAt('burst.method.0', 5_000 + SLOW_RPC_RATE_LIMIT_MS + 100)
    expect(spans.at(-1)?.attributes.suppressedCount).toBe(4)

    // Global cap: push past 64 within one 15 s window across 20 distinct methods.
    resetSlowRpcTraceStateForTests()
    spans.length = 0
    endAt = 5_000
    for (let m = 0; m < 20; m++) {
      for (let i = 0; i < 4; i++) {
        emitSlowAt(`m.${m}`, endAt)
        endAt += 10
      }
    }
    expect(spans).toHaveLength(MAX_SLOW_RPC_GLOBAL_PER_WINDOW)

    // After the 15 s window elapses, the next admitted span reports the 16 globally suppressed spans.
    emitSlowAt('m.after', 5_000 + SLOW_RPC_RATE_LIMIT_MS + 100)
    expect(spans).toHaveLength(MAX_SLOW_RPC_GLOBAL_PER_WINDOW + 1)
    expect(spans.at(-1)?.attributes.suppressedCount).toBe(16)
  })

  it('writes nothing for fast requests', () => {
    const spans = captureSpans()
    let now = 1_000
    for (let i = 0; i < 100; i++) {
      const finish = beginTrackedRpcCall({ scope: 'remote', method: `fast.${i}` }, () => now)
      now += 10
      finish('ok')
    }
    expect(spans).toHaveLength(0)
  })
})
