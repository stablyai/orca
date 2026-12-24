import type { Hono } from 'hono'
import type { RelayConfig } from '../config.js'
import { DRAIN_PACE_WINDOW_MAX_MS } from './cell-drain-routes.js'
import type { RelayAppEnv, RelayAppOperations } from './relay-app-operations.js'

export function registerReadinessRoutes(
  app: Hono<RelayAppEnv>,
  config: RelayConfig,
  operations: Pick<
    RelayAppOperations,
    | 'ready'
    | 'readinessDegradation'
    | 'readinessLocal'
    | 'localReadiness'
  >
): void {
  // Google Front End reserves /healthz. Report drain cap before isolation so an unsupported pace refuses without touching the cell.
  app.get('/health', (context) =>
    context.json({
      ok: true,
      connectionCapacityProtocol: 2,
      // Placement takes min(configured, cell-reported) cap, so a fleet raise may precede the rolls.
      ...(config.role === 'cell' ? {} : { capacityReportedCapMin: true }),
      drainPaceWindowMaxMs: DRAIN_PACE_WINDOW_MAX_MS
    })
  )
  app.get('/ready', async (context) => {
    const ready = await operations.ready()
    if (operations.localReadiness && operations.readinessLocal?.()) {
      // The probes still ran above, so their failures are still reported, but never decide.
      const local = operations.localReadiness()
      if (!local.ready) {
        return context.json({ error: local.reason }, 503)
      }
      if (local.failing.length === 0) {
        return context.json({ ok: true })
      }
      return context.json({ ok: true, degraded: true, dependency: local.failing })
    }
    if (!ready) {
      return context.json({ error: 'dependency_unavailable' }, 503)
    }
    const dependency = operations.readinessDegradation?.() ?? []
    // Still the 200 the load balancer needs, with the marker that says the answer is remembered.
    if (dependency.length === 0) {
      return context.json({ ok: true })
    }
    return context.json({ ok: true, degraded: true, dependency })
  })
}
