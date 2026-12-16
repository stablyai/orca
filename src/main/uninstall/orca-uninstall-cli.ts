import type { CliInstallStatus } from '../../shared/cli/cli-install-types'
import type { OrcaUninstallPlan } from '../../shared/uninstall/orca-uninstall-types'
import type { OrcaUninstallHost } from './orca-uninstall-cleanup'
import { resolveEntryPath } from '../filesystem/resolve-entry-path'
import { commandStillRegisteredDetail } from './orca-uninstall-detail-copy'
import { orcaUninstallErrorText as errorText } from './orca-uninstall-error-text'

export function isOrcaOwnedCli(status: CliInstallStatus | null): status is CliInstallStatus {
  return status !== null && (status.state === 'installed' || status.state === 'stale')
}

export async function runCliCommand(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost
): Promise<OrcaUninstallPlan['cliCommand']> {
  const entry = plan.cliCommand
  if (!entry || entry.state === 'removed') {
    return entry
  }
  try {
    if (!entry.commandPath || !entry.targetPath) {
      throw new Error('Missing confirmed CLI command path.')
    }
    if ((await resolveEntryPath(entry.commandPath)) !== entry.targetPath) {
      return {
        ...entry,
        targetChange: 'cli-command',
        state: 'error',
        detail: 'CLI command directory changed since confirmation. Review the uninstall plan again.'
      }
    }
    const status = await host.removeCli(entry.commandPath, entry.targetPath)
    if (status.commandPath !== entry.commandPath || status.state === 'unsupported') {
      throw new Error('Could not verify removal of the confirmed CLI command.')
    }
    return isOrcaOwnedCli(status)
      ? { ...entry, state: 'error', detail: status.detail ?? commandStillRegisteredDetail() }
      : { ...entry, state: 'removed', detail: null }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}
