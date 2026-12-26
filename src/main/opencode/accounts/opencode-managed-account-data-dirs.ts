import { getManagedDataAccountService } from '../../managed-data-accounts/service'
import { resolveOpenCodeDataDirectory } from './opencode-data-directory'

/** History must cover every account's store, not only the one Orca's own environment points at. */
export function managedOpenCodeAccountDataDirs(): string[] {
  try {
    return getManagedDataAccountService()
      .transcriptEnvironments('opencode')
      .map((environment) => resolveOpenCodeDataDirectory(environment))
  } catch (error) {
    console.warn('[opencode-accounts] Could not read OpenCode managed accounts:', error)
    return []
  }
}

export function hasManagedOpenCodeAccounts(): boolean {
  try {
    return getManagedDataAccountService().list('opencode').accounts.length > 0
  } catch {
    // An unreadable list cannot prove that no pane uses an account.
    return true
  }
}
