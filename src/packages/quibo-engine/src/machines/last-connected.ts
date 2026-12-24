import type { EngineContext, Id } from '../contracts'

/** Notes that a computer's app is, or was until now, connected to this engine. */
export async function recordConnected(context: EngineContext, machineId: Id): Promise<void> {
  await context.db.query(
    'UPDATE machines SET last_connected_at = $2 WHERE id = $1 AND removed_at IS NULL',
    [machineId, context.clock.now()]
  )
}
