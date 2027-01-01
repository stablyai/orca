import type { CliInstallStatus } from '#shared/cli/cli-install-types'

/** A null `pathConfigured` (PATH unreadable) counts as available, so callers don't prompt. */
export function isOrcaCliAvailableOnPath(status: CliInstallStatus | null | undefined): boolean {
  return (
    status?.pathConfigured === null ||
    (status?.state === 'installed' && status.pathConfigured) ||
    Boolean(status?.packagedCommandPath)
  )
}
