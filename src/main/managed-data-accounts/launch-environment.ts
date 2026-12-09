import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'
import { MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS } from '../../shared/agent-launch/environment/managed-data-account-environment'
import { getAgentLaunchExecutableName } from '../../shared/agent-launch/startup/agent-command-line-intent'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID
} from '../../shared/agent-launch/environment/managed-data-account-resume'

export function applyManagedDataAccountEnvironment(
  environment: Record<string, string>,
  options: { launchAgent?: TuiAgent; launchCommand?: string; isWsl?: boolean }
): void {
  const requestedAccountId = environment[MANAGED_DATA_ACCOUNT_RESUME_ENV]
  delete environment[MANAGED_DATA_ACCOUNT_RESUME_ENV]
  const service = getManagedDataAccountService()
  service.restoreOriginalEnvironment(environment)
  const inherited = { ...process.env }
  service.restoreOriginalEnvironment(inherited)
  for (const key of MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS) {
    const value = inherited[key]
    if (environment[key] === undefined && value !== undefined) {
      environment[key] = value
    }
  }
  if (options.isWsl) {
    return
  }
  const agent = options.launchAgent ?? getAgentLaunchExecutableName(options.launchCommand)
  const provider =
    agent === 'opencode' || agent === 'opencode2'
      ? 'opencode'
      : agent === 'devin'
        ? 'devin'
        : agent === 'mistral-vibe' || agent === 'vibe'
          ? 'mistral-vibe'
          : null
  if (!provider) {
    return
  }
  const selected = managedAccountLaunchEnvironment(service, provider, requestedAccountId)
  // Vibe accounts carry their home in VIBE_HOME; the other providers in XDG_DATA_HOME.
  const dataHome = provider === 'mistral-vibe' ? selected.VIBE_HOME : selected.XDG_DATA_HOME
  if (!dataHome) {
    if (requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
      // Later launch checks can't see the consumed request; a bare marker means the System store.
      environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
    }
    return
  }
  service.captureOriginalEnvironment(environment, selected)
  Object.assign(environment, selected)
  environment.ORCA_DATA_ACCOUNT_DATA_HOME = dataHome
  if (selected.XDG_STATE_HOME !== undefined) {
    environment.ORCA_DATA_ACCOUNT_STATE_HOME = selected.XDG_STATE_HOME
  }
  environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
  if (provider === 'opencode') {
    // Clear overrides that could bypass the selected profile's credentials.
    environment.OPENCODE_AUTH_CONTENT = ''
    environment.OPENCODE_DB = 'opencode.db'
  }
}

/** A resumed session's owning store wins; a removed owner falls back to the active account. */
export function managedAccountLaunchEnvironment(
  service: Pick<ManagedDataAccountService, 'environmentForAccount' | 'launchEnvironment'>,
  provider: ManagedDataAccountProvider,
  requestedAccountId: string | undefined
): Record<string, string> {
  if (requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
    return {}
  }
  if (requestedAccountId) {
    try {
      return service.environmentForAccount(provider, requestedAccountId)
    } catch {
      // Removed owner.
    }
  }
  return service.launchEnvironment(provider)
}
