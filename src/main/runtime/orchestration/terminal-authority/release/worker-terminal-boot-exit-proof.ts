import { currentSystemBootId } from '../../../../system/system-boot'
import { parseWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isMintedPtyIncarnation } from './worker-terminal-process-liveness'

/** Binds a boot id to its incarnation so a downgrade rewriting process_incarnation alone cannot leave a stale stamp. */
export function formatWorkerTerminalProcessBootStamp(
  bootId: string,
  processIncarnation: string
): string {
  return JSON.stringify({ bootId, processIncarnation })
}

/** The boot stamp recorded beside a minted PTY incarnation: this machine's for a local or local-WSL scope, else null. */
export function workerTerminalProcessBootId(
  hostScope: string | null | undefined,
  processIncarnation: string | null | undefined
): string | null {
  if (!processIncarnation || !isMintedPtyIncarnation(processIncarnation)) {
    return null
  }
  const scope = parseWorkerTerminalHostScope(hostScope ?? null)
  const bootId = scope && scope.kind !== 'ssh' ? currentSystemBootId() : null
  return bootId ? formatWorkerTerminalProcessBootStamp(bootId, processIncarnation) : null
}

function parseBootIdForIncarnation(raw: unknown, processIncarnation: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'bootId' in parsed &&
      'processIncarnation' in parsed &&
      typeof parsed.bootId === 'string' &&
      parsed.bootId.length > 0 &&
      parsed.processIncarnation === processIncarnation
    ) {
      return parsed.bootId
    }
  } catch {
    return null
  }
  return null
}

/** A PTY started in another boot of this machine cannot still run here; the caller vouches the scope is local.
 *  Every row naming it must carry a stamp bound to this incarnation for another boot: missing or mismatched proves nothing. */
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
      rows.every((row) => {
        const bootId = parseBootIdForIncarnation(row.process_boot_id, processIncarnation)
        return bootId !== null && bootId !== currentBootId
      })
    )
  } catch {
    return false
  }
}
