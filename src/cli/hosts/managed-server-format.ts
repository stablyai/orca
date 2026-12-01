import type { OrcadManagedRuntimeStatus } from '../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'

function count(value: number | null): string {
  return value === null ? 'unverifiable' : String(value)
}

/** liveSessions also holds the chats the daemon keeps; this line names terminals alone. */
function terminalsOnly(census: OrcadManagedRuntimeStatus['terminals']): number | null {
  const live = census.liveSessions
  return live === null ? null : live - Math.min(census.liveRelays ?? 0, live)
}

export function formatManagedServerStatus(status: OrcadManagedRuntimeStatus): string {
  const lines = [
    `Active version: ${status.activeVersion ?? 'none'}${status.activeAppVersion ? ` (Orca ${status.activeAppVersion})` : ''}`,
    `Previous version: ${status.previousVersion ?? 'none'}${status.rollbackAvailable ? ' (rollback available)' : ''}`,
    `Live terminals: ${count(terminalsOnly(status.terminals))}`
  ]
  if (status.recovery) {
    lines.push(
      `Interrupted ${status.recovery.operation} of ${status.recovery.version} (${status.recovery.phase}); run \`orca environment recover\`.`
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
      `Update available: ${status.availableUpdate}; run \`orca environment update --environment ${status.environmentId}\`.`
    )
  }
  return lines.join('\n')
}
