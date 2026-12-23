import type { Queryable } from '../contracts'
import type { Row } from './sync-row'

export const MACHINE_EVENTS = new Set(['machine.run-agents', 'machine.removed'])

/** A machine row never carries these: only a new event may change them on central. */
export async function applyMachineEvent(tx: Queryable, event: Row, data: Row): Promise<void> {
  if (event.type === 'machine.removed') {
    await tx.query('SELECT quibo_remove_machine($1, $2)', [data.machineId, event.created_at])
    return
  }
  await tx.query('UPDATE machines SET run_agents = $2 WHERE id = $1 AND removed_at IS NULL', [
    data.machineId,
    data.runAgents
  ])
}
