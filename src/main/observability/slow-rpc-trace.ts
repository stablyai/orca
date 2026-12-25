import { hasActiveTraceSink, startSpan } from './tracer'

export const SLOW_RPC_THRESHOLD_MS = 2_000
export const SLOW_RPC_RATE_LIMIT_MS = 15_000
export const MAX_SLOW_RPC_RATE_LIMIT_ENTRIES = 64

export type SlowRpcScope = 'remote' | 'remote-server' | 'local'
export type SlowRpcOutcome = 'ok' | 'error' | 'aborted'

type RateLimitEntry = {
  lastEmittedAt: number
  suppressedCount: number
}

const rateLimitByMethod = new Map<string, RateLimitEntry>()

/** Time an RPC call and emit a rate-limited `runtime.rpc.slow` span if it runs 2 s past any requested wait. */
export function beginTrackedRpcCall(
  call: {
    scope: SlowRpcScope
    method: string
    environmentId?: string
    params?: unknown
  },
  now: () => number = () => performance.now()
): (outcome: SlowRpcOutcome) => void {
  const requestedMs = requestedWaitMs(call.params)
  // An open-ended wait (orchestration.check --wait, terminal.wait without timeout) is never a stall.
  if (requestedMs === 0 && isOpenEndedWait(call.method, call.params)) {
    return () => undefined
  }
  const startMs = now()
  // Long-polls and bounded waits are only slow past the wait they asked for.
  const thresholdMs = SLOW_RPC_THRESHOLD_MS + requestedMs

  let finished = false
  return (outcome: SlowRpcOutcome) => {
    if (finished) {
      return
    }
    finished = true

    const endMs = now()
    const durationMs = Math.max(0, Math.round(endMs - startMs))
    if (durationMs < thresholdMs || !hasActiveTraceSink()) {
      return
    }

    const key = `${call.scope}:${call.method}`
    const existing = rateLimitByMethod.get(key)
    if (existing && endMs - existing.lastEmittedAt < SLOW_RPC_RATE_LIMIT_MS) {
      existing.suppressedCount += 1
      return
    }

    const suppressedCount = existing?.suppressedCount ?? 0
    if (existing) {
      rateLimitByMethod.delete(key)
    } else if (rateLimitByMethod.size >= MAX_SLOW_RPC_RATE_LIMIT_ENTRIES) {
      const oldestKey = rateLimitByMethod.keys().next().value
      if (oldestKey !== undefined) {
        rateLimitByMethod.delete(oldestKey)
      }
    }
    rateLimitByMethod.set(key, { lastEmittedAt: endMs, suppressedCount: 0 })

    const { environmentId } = call
    startSpan('runtime.rpc.slow', {
      kind: call.scope === 'remote' ? 'client' : 'server',
      attributes: {
        'rpc.scope': call.scope,
        'rpc.method': call.method,
        'rpc.duration_ms': durationMs,
        'rpc.outcome': outcome,
        ...(environmentId ? { environmentId } : {}),
        ...(suppressedCount > 0 ? { suppressedCount } : {})
      }
    }).end()
  }
}

function isOpenEndedWait(method: string, params: unknown): boolean {
  return (
    /(?:\.wait|Wait|\.await)$/.test(method) ||
    (!!params && typeof params === 'object' && Reflect.get(params, 'wait') === true)
  )
}

function requestedWaitMs(params: unknown): number {
  if (!params || typeof params !== 'object') {
    return 0
  }
  const wait = (key: string): number => {
    const value: unknown = Reflect.get(params, key)
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
  }
  return Math.max(wait('waitMs'), wait('timeoutMs'))
}

export function resetSlowRpcTraceStateForTests(): void {
  rateLimitByMethod.clear()
}

/** Run an async RPC call under `beginTrackedRpcCall`, mapping `ok`/abort/error outcomes cleanly. */
export async function traceTrackedRpcCall<T extends { ok: boolean }>(
  call: {
    scope: SlowRpcScope
    method: string
    environmentId?: string
    params?: unknown
    signals?: readonly (AbortSignal | undefined)[]
  },
  run: () => Promise<T>
): Promise<T> {
  const finish = beginTrackedRpcCall(call)
  let outcome: SlowRpcOutcome = 'error'
  const isAborted = (): boolean => call.signals?.some((signal) => signal?.aborted) === true
  try {
    const response = await run()
    outcome = response.ok ? 'ok' : isAborted() ? 'aborted' : 'error'
    return response
  } catch (error) {
    if (isAborted() || (error instanceof Error && error.name === 'AbortError')) {
      outcome = 'aborted'
    }
    throw error
  } finally {
    finish(outcome)
  }
}
