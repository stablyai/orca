import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'
import { MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS } from '../../shared/agent-launch/environment/managed-data-account-environment'
import { getAgentLaunchExecutableName } from '../../shared/agent-launch/startup/agent-command-line-intent'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID
} from '../../shared/agent-launch/environment/managed-data-account-resume'

/** Returns the saved profile the launch runs on (null for the user's own store), or null when none applies. */
export function applyManagedDataAccountEnvironment(
  environment: Record<string, string>,
  options: { launchAgent?: TuiAgent; launchCommand?: string; isWsl?: boolean }
): ManagedDataLaunchProfile | null {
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
    return null
  }
  const agent = options.launchAgent ?? getAgentLaunchExecutableName(options.launchCommand)
  const provider =
    agent === 'opencode' || agent === 'opencode2' ? 'opencode' : agent === 'devin' ? 'devin' : null
  if (!provider) {
    return null
  }
  const { env: selected, accountId } = resolveManagedAccountLaunch(
    service,
    provider,
    requestedAccountId
  )
  if (!selected.XDG_DATA_HOME) {
    if (provider === 'opencode' && requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
      // Later launch checks can't see the consumed request; a bare marker means the System store.
      environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
    }
    return { provider, accountId: null }
  }
  service.captureOriginalEnvironment(environment, selected)
  Object.assign(environment, selected)
  environment.ORCA_DATA_ACCOUNT_DATA_HOME = selected.XDG_DATA_HOME
  environment.ORCA_DATA_ACCOUNT_STATE_HOME = selected.XDG_STATE_HOME
  environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
  if (provider === 'opencode') {
    // Clear overrides that could bypass the selected profile's credentials.
    environment.OPENCODE_AUTH_CONTENT = ''
    environment.OPENCODE_DB = 'opencode.db'
  }
  return { provider, accountId }
}

export type ManagedDataLaunchProfile = {
  provider: ManagedDataAccountProvider
  accountId: string | null
}

/** A resumed session's owning store wins; a removed owner falls back to the active account. */
export function managedAccountLaunchEnvironment(
  service: Pick<ManagedDataAccountService, 'environmentForAccount' | 'list'>,
  provider: ManagedDataAccountProvider,
  requestedAccountId: string | undefined
): Record<string, string> {
  return resolveManagedAccountLaunch(service, provider, requestedAccountId).env
}

function resolveManagedAccountLaunch(
  service: Pick<ManagedDataAccountService, 'environmentForAccount' | 'list'>,
  provider: ManagedDataAccountProvider,
  requestedAccountId: string | undefined
): { env: Record<string, string>; accountId: string | null } {
  if (requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
    return { env: {}, accountId: null }
  }
  if (requestedAccountId) {
    try {
      return {
        env: service.environmentForAccount(provider, requestedAccountId),
        accountId: requestedAccountId
      }
    } catch {
      // Removed owner.
    }
  }
  const state = service.list(provider)
  const accountId = state.activeAccountId
  return accountId
    ? { env: service.environmentForAccount(provider, accountId, state), accountId }
    : { env: {}, accountId: null }
}
