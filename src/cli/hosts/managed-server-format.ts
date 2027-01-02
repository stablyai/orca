import type { OrcadManagedRuntimeStatus } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  countOrcadTerminals,
  formatOrcadTerminalCensusFailure
} from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { environmentFlag } from './remote-server-selection'

function formatLiveTerminals(terminals: OrcadManagedRuntimeStatus['terminals']): string {
  const live = countOrcadTerminals(terminals)
  if (live !== null) {
    return String(live)
  }
  return terminals.unverifiableCause
    ? `unverifiable (${formatOrcadTerminalCensusFailure(terminals.unverifiableCause)})`
    : 'unverifiable'
}

export function formatManagedServerStatus(status: OrcadManagedRuntimeStatus): string {
  const lines = [
    `Active version: ${status.activeVersion ?? 'none'}${status.activeAppVersion ? ` (Orca ${status.activeAppVersion})` : ''}`,
    `Previous version: ${status.previousVersion ?? 'none'}${status.rollbackAvailable ? ' (rollback available)' : ''}`,
    `Live terminals: ${formatLiveTerminals(status.terminals)}`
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
