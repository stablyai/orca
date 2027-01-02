import type { ErrorHandler } from 'hono'
import { HostTurnsFull } from '../delivery/host-turns.js'
import type { PushObservability } from '../push-observability.js'

export function answerRequestError(observability: PushObservability): ErrorHandler {
  return (error, context) => {
    if (error instanceof HostTurnsFull) {
      // Hosts retry a 503 once, and an alert already queued for one of its phones is not queued twice.
      observability.record('send_busy')
      context.header('Retry-After', '1')
      return context.json({ error: 'busy' }, 503)
    }
    observability.record('request_error')
    // Default Hono logging exposes pg row detail; log only error names.
    console.warn(
      JSON.stringify({
        event: 'orca_push_request_failed',
        error: error instanceof Error ? error.name : 'unknown'
      })
    )
    return context.json({ error: 'internal' }, 500)
  }
}
