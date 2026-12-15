import type { CrashReportDetailValue } from '../../shared/crash-reporting/crash-reporting'
import { hasActiveTraceSink, startSpan } from './tracer'

export const SLOW_RPC_THRESHOLD_MS = 2_000
export const SLOW_RPC_RATE_LIMIT_MS = 15_000
export const MAX_SLOW_RPC_RATE_LIMIT_ENTRIES = 64
export const MAX_IN_FLIGHT_RPC_ENTRIES = 64
const MAX_STALLED_IN_FLIGHT_REPORTED = 3

export type SlowRpcScope = 'remote' | 'local'
export type SlowRpcOutcome = 'ok' | 'error' | 'aborted'

type RateLimitEntry = {
  lastEmittedAt: number
  suppressedCount: number
}

type InFlightRpcEntry = {
  scope: SlowRpcScope
  method: string
  startMs: number
  thresholdMs: number
}

const rateLimitByMethod = new Map<string, RateLimitEntry>()
const inFlightCalls = new Map<number, InFlightRpcEntry>()
let nextInFlightToken = 1

/** Track an RPC call in flight and emit a rate-limited `runtime.rpc.slow` span if it exceeds 2 s. */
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
  let token: number | null = null
  if (inFlightCalls.size < MAX_IN_FLIGHT_RPC_ENTRIES) {
    token = nextInFlightToken++
    inFlightCalls.set(token, { scope: call.scope, method: call.method, startMs, thresholdMs })
  }

  let finished = false
  return (outcome: SlowRpcOutcome) => {
    if (finished) {
      return
    }
    finished = true
    if (token !== null) {
      inFlightCalls.delete(token)
    }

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

/** Return the 3 oldest in-flight RPC calls older than 2 s for unresponsive/input-stall diagnostics. */
export function describeStalledInFlightRpcCalls(
  now: () => number = () => performance.now()
): Record<string, CrashReportDetailValue> {
  if (inFlightCalls.size === 0) {
    return {}
  }
  const currentMs = now()
  const result: Record<string, CrashReportDetailValue> = {}
  let stalledCount = 0

  for (const entry of inFlightCalls.values()) {
    const ageMs = currentMs - entry.startMs
    if (ageMs < entry.thresholdMs) {
      continue
    }
    if (stalledCount < MAX_STALLED_IN_FLIGHT_REPORTED) {
      result[`stalledRpc${stalledCount}`] = `${entry.scope}:${entry.method}:${Math.round(ageMs)}ms`
    }
    stalledCount += 1
  }

  if (stalledCount === 0) {
    return {}
  }
  result.stalledRpcCount = stalledCount
  return result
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
  inFlightCalls.clear()
  nextInFlightToken = 1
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
