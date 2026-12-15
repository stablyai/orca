import { AsyncLocalStorage } from 'node:async_hooks'
import { hasActiveTraceSink, startSpan } from '../../observability/tracer'

type ParseCacheTrace = {
  active: boolean
  operations: number
  rowAttempts: number
  sqliteMs: number
  errors: number
  firstError: Error | string | undefined
}

const sqliteTrace = new AsyncLocalStorage<ParseCacheTrace>()
const UNSCOPED_ERROR_INTERVAL_MS = 1_000
let lastUnscopedErrorAt = Number.NEGATIVE_INFINITY

export function activeParseCacheTrace() {
  const trace = sqliteTrace.getStore()
  return trace?.active ? trace : undefined
}

export function traceUnscopedParseCacheError(error: unknown): void {
  const now = performance.now()
  if (!hasActiveTraceSink() || now - lastUnscopedErrorAt < UNSCOPED_ERROR_INTERVAL_MS) {
    return
  }
  lastUnscopedErrorAt = now
  startSpan('aiVault.parseCache.sqlite', { attributes: { operation: 'unscoped' } }).fail(
    error instanceof Error ? error : String(error)
  )
}

export async function withSessionParseCacheTrace<T>(
  operation: 'scan' | 'index' | 'titles' | 'flush' | 'prune',
  run: () => Promise<T>
): Promise<T> {
  if (!hasActiveTraceSink()) {
    return run()
  }
  const trace: ParseCacheTrace = {
    active: true,
    operations: 0,
    rowAttempts: 0,
    sqliteMs: 0,
    errors: 0,
    firstError: undefined
  }
  const span = startSpan('aiVault.parseCache.sqlite', {
    attributes: { operation },
    shouldRecord: () => trace.operations > 0
  })
  try {
    return await sqliteTrace.run(trace, run)
  } finally {
    // Timers and detached work can inherit the context after the operation exits.
    trace.active = false
    span.setAttribute('operations', trace.operations)
    span.setAttribute('rowAttempts', trace.rowAttempts)
    span.setAttribute('sqliteMs', trace.sqliteMs)
    span.setAttribute('errors', trace.errors)
    if (trace.firstError !== undefined) {
      span.fail(trace.firstError)
    } else {
      span.end()
    }
  }
}
