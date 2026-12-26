import type { OrcadManagedRuntimeStatus } from '../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { countOrcadTerminals } from '../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { environmentFlag } from './remote-server-selection'

function count(value: number | null): string {
  return value === null ? 'unverifiable' : String(value)
}

export function formatManagedServerStatus(status: OrcadManagedRuntimeStatus): string {
  const lines = [
    `Active version: ${status.activeVersion ?? 'none'}${status.activeAppVersion ? ` (Orca ${status.activeAppVersion})` : ''}`,
    `Previous version: ${status.previousVersion ?? 'none'}${status.rollbackAvailable ? ' (rollback available)' : ''}`,
    `Live terminals: ${count(countOrcadTerminals(status.terminals))}`
  ]
  const environment = environmentFlag(status.environmentId)
  if (status.recovery) {
    lines.push(
      `Interrupted ${status.recovery.operation} of ${status.recovery.version} (${status.recovery.phase}); run \`${resolveInvokedCliCommand()} environment recover ${environment}\`.`
    )
  }
  if (status.migration) {
    lines.push(`Migration into this server: ${status.migration.phase}`)
  }
  if (status.deferredUpdate) {
    lines.push(
      `Deferred update to ${status.deferredUpdate.candidateVersion}: ${status.deferredUpdate.reason}`
    )
  }
  if (status.availableUpdate) {
    lines.push(
      `Update available: ${status.availableUpdate}; run \`${resolveInvokedCliCommand()} environment update ${environment}\`.`
    )
  }
  return lines.join('\n')
}
