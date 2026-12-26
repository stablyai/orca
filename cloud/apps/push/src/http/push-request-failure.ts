import type { Context } from 'hono'
import { PushDatabaseBusyError } from '../database/push-request-database.js'
import type { PushObservability } from '../push-observability.js'

export function respondBusy(context: Context, observability: PushObservability): Response {
  observability.record('request_busy')
  context.header('Retry-After', '1')
  return context.json({ error: 'busy' }, 503)
}

// Default Hono logging exposes pg row detail; log only error names.
export function respondToRequestFailure(
  error: Error,
  context: Context,
  observability: PushObservability
): Response {
  if (error instanceof PushDatabaseBusyError) {
    return respondBusy(context, observability)
  }
  observability.record('request_error')
  console.warn(JSON.stringify({ event: 'orca_push_request_failed', error: error.name }))
  return context.json({ error: 'internal' }, 500)
}
