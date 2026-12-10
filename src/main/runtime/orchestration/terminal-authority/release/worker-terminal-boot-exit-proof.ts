import { currentSystemBootId } from '../../../../system/system-boot'
import { parseWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isMintedPtyIncarnation } from './worker-terminal-process-liveness'

/** The boot id recorded beside a PTY incarnation: this machine's for a local or local-WSL scope, else null. */
export function workerTerminalProcessBootId(hostScope: string | null | undefined): string | null {
  const scope = parseWorkerTerminalHostScope(hostScope ?? null)
  return scope && scope.kind !== 'ssh' ? currentSystemBootId() : null
}

/** A PTY started in another boot of this machine cannot still run here; the caller vouches the scope is local.
 *  Every row naming it must carry a boot id other than this one: a row without one proves nothing. */
export function localWorkerTerminalStartedInEarlierBoot(
  db: OrchestrationDb | null,
  processIncarnation: string,
  currentBootId: string | null = currentSystemBootId()
): boolean {
  if (!db || !currentBootId || !isMintedPtyIncarnation(processIncarnation)) {
    return false
  }
  try {
    const rows = db.db
      .prepare(
        `SELECT process_boot_id FROM worker_terminal_resources WHERE process_incarnation = ?`
      )
      .all(processIncarnation)
    return (
      rows.length > 0 &&
      rows.every(
        (row) => typeof row.process_boot_id === 'string' && row.process_boot_id !== currentBootId
      )
    )
  } catch {
    return false
  }
}
