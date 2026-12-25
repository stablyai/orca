import type { CliInstallStatus } from '../../../../../shared/cli/cli-install-types'

export function isOrcaCliAvailableOnPath(status: CliInstallStatus | null | undefined): boolean {
  return status?.state === 'installed' && status.pathConfigured === true
}
