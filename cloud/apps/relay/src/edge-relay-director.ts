import type { RelayConfig } from './config.js'
import type { RelayDatabase } from './database/database.js'
import { createEdgeAdmin } from './edge-admin-client.js'
import { EDGE_CELL_ID, EdgeAssignments } from './edge-relay.js'
import type { EdgeControl } from './edge-relay-control.js'
import { EdgeEvacuation } from './edge-relay-evacuation.js'

type DirectorEdge = { assignments: EdgeAssignments; evacuation: EdgeEvacuation | undefined }

// Relay edge: directors with an edge URL seed the edge cell and then answer the cohort there.
// Until the seed lands (or if it fails) the override answers nothing and today's path runs.
export function startDirectorEdge(
  config: RelayConfig,
  database: RelayDatabase,
  options: { edgeControl?: EdgeControl; now?: () => number; random?: () => number }
): DirectorEdge | undefined {
  if (config.role !== 'director' || !config.edge) {
    return undefined
  }
  const { edgeControl, now, random } = options
  const edge = edgeControl ? { ...config.edge, control: edgeControl.flags } : config.edge
  const admin = edge.adminSigningKey
    ? createEdgeAdmin({
        cellUrl: edge.cellUrl,
        signingKey: edge.adminSigningKey,
        issuer: config.publicUrl
      })
    : undefined
  const assignments = new EdgeAssignments(database, edge, now, admin)
  // Hosts that left the cohort are drained off the edge, rather than waiting out their lease.
  const evacuation = admin
    ? new EdgeEvacuation(database, edge, admin, EDGE_CELL_ID, now, random)
    : undefined
  evacuation?.start()
  // A rollback (mode off/down, a smaller share) starts draining within seconds.
  edgeControl?.onChange(() => evacuation?.controlChanged())
  void assignments.ensureEdgeCell().then(
    () => console.warn(JSON.stringify({ event: 'orca_relay_edge_cell_ready' })),
    (error: unknown) =>
      console.error(
        JSON.stringify({
          event: 'orca_relay_edge_cell_seed_failed',
          reason: error instanceof Error ? error.message : 'unknown'
        })
      )
  )
  return { assignments, evacuation }
}
