import { hasActiveTraceSink, startSpan } from './tracer'

export const SLOW_RPC_THRESHOLD_MS = 2_000
export const SLOW_RPC_RATE_LIMIT_MS = 15_000
export const MAX_SLOW_RPC_RATE_LIMIT_ENTRIES = 64
export const MAX_SLOW_RPC_PER_METHOD_PER_WINDOW = 8
export const MAX_SLOW_RPC_GLOBAL_PER_WINDOW = 64

const OPAQUE_REQUEST_ID_PATTERN = /^[0-9a-f][0-9a-f-]{6,62}[0-9a-f]$/i
const LOOP_GAP_REPORT_MIN_MS = 100

export type SlowRpcScope = 'remote' | 'remote-server' | 'local'
export type SlowRpcOutcome = 'ok' | 'error' | 'aborted'
type SlowRpcDetails = { requestId?: string; attributes?: Record<string, number> }
type TrackedRpcCall = {
  scope: SlowRpcScope
  method: string
  requestId?: string
  environmentId?: string
  params?: unknown
  startedAt?: number
  readDetails?: (endAt: number) => SlowRpcDetails | undefined
}
export const isOpaqueRpcRequestId = (id: string | undefined): id is string =>
  typeof id === 'string' && OPAQUE_REQUEST_ID_PATTERN.test(id)

type RateLimitEntry = {
  windowStartMs: number
  emittedCount: number
  suppressedCount: number
}

const rateLimitByMethod = new Map<string, RateLimitEntry>()
let globalWindowStartMs = -Infinity
let globalWindowCount = 0
let globalSuppressedCount = 0
let readEventLoopGap: ((startMs: number, endMs: number, now?: number) => number) | null = null

export function setSlowRpcEventLoopGapReader(
  reader: ((startMs: number, endMs: number, now?: number) => number) | null
): void {
  readEventLoopGap = reader
}

export function resetSlowRpcTraceStateForTests(): void {
  rateLimitByMethod.clear()
  globalWindowStartMs = -Infinity
  globalWindowCount = 0
  globalSuppressedCount = 0
}

/** Time an RPC call and emit a burst-capped `runtime.rpc.slow` span if it runs 2 s past any requested wait. */
export function beginTrackedRpcCall(
  call: TrackedRpcCall,
  now: () => number = () => performance.now()
): (outcome: SlowRpcOutcome) => void {
  const requestedMs = requestedWaitMs(call.params)
  // An open-ended wait (orchestration.check --wait, terminal.wait without timeout) is never a stall.
  if (requestedMs === 0 && isOpenEndedWait(call.method, call.params)) {
    return () => undefined
  }
  const startMs = call.startedAt ?? now()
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
    const inMethod =
      existing !== undefined && endMs - existing.windowStartMs < SLOW_RPC_RATE_LIMIT_MS
    if (inMethod && existing.emittedCount >= MAX_SLOW_RPC_PER_METHOD_PER_WINDOW) {
      existing.suppressedCount += 1
      return
    }
    const inGlobal = endMs - globalWindowStartMs < SLOW_RPC_RATE_LIMIT_MS
    if (inGlobal && globalWindowCount >= MAX_SLOW_RPC_GLOBAL_PER_WINDOW) {
      globalSuppressedCount += 1
      return
    }
    const suppressedCount = (existing?.suppressedCount ?? 0) + globalSuppressedCount
    globalSuppressedCount = 0
    globalWindowStartMs = inGlobal ? globalWindowStartMs : endMs
    globalWindowCount = inGlobal ? globalWindowCount + 1 : 1
    if (existing) {
      rateLimitByMethod.delete(key)
    } else if (rateLimitByMethod.size >= MAX_SLOW_RPC_RATE_LIMIT_ENTRIES) {
      const oldestKey = rateLimitByMethod.keys().next().value
      if (oldestKey !== undefined) {
        rateLimitByMethod.delete(oldestKey)
      }
    }
    rateLimitByMethod.set(key, {
      windowStartMs: inMethod ? existing.windowStartMs : endMs,
      emittedCount: inMethod ? existing.emittedCount + 1 : 1,
      suppressedCount: 0
    })

    const details = call.readDetails?.(endMs)
    const rawId = details?.requestId ?? call.requestId
    const requestId = isOpaqueRpcRequestId(rawId) ? rawId : undefined
    const loopGapMs = readEventLoopGap?.(startMs, endMs, endMs) ?? 0
    const { environmentId } = call
    startSpan('runtime.rpc.slow', {
      kind: call.scope === 'remote' ? 'client' : 'server',
      attributes: {
        'rpc.scope': call.scope,
        'rpc.method': call.method,
        ...(requestId ? { 'rpc.request_id': requestId } : {}),
        'rpc.duration_ms': durationMs,
        ...details?.attributes,
        ...(loopGapMs >= LOOP_GAP_REPORT_MIN_MS ? { 'rpc.loop_gap_ms': loopGapMs } : {}),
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

/** Run an async RPC call under `beginTrackedRpcCall`, mapping `ok`/abort/error outcomes cleanly. */
export async function traceTrackedRpcCall<T extends { ok: boolean }>(
  call: TrackedRpcCall & { signals?: readonly (AbortSignal | undefined)[] },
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
