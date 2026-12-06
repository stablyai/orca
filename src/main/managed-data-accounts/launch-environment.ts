import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import {
  getManagedDataAccountService,
  supportsManagedDataAccountLaunch,
  WINDOWS_DEVIN_ACCOUNT_ERROR,
  type ManagedDataAccountService
} from './service'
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
  const service = getManagedDataAccountService()
  const agent = options.isWsl
    ? undefined
    : (options.launchAgent ?? getAgentLaunchExecutableName(options.launchCommand))
  let provider: ManagedDataAccountProvider | null =
    agent === 'opencode' || agent === 'opencode2' ? 'opencode' : agent === 'devin' ? 'devin' : null
  let requestedOpenCodeEnvironment: Record<string, string> | undefined
  if (
    process.platform === 'win32' &&
    !options.isWsl &&
    requestedAccountId &&
    requestedAccountId !== SYSTEM_DATA_ACCOUNT_RESUME_ID
  ) {
    if (
      provider === 'devin' ||
      service
        .list('devin')
        .accounts.some(({ id }) => id.toLowerCase() === requestedAccountId.toLowerCase())
    ) {
      throw new Error(WINDOWS_DEVIN_ACCOUNT_ERROR)
    }
    // Resolve the owner before a shell wrapper can lose the account selection.
    requestedOpenCodeEnvironment = service.environmentForAccount('opencode', requestedAccountId)
    if (!options.launchAgent) {
      provider ??= 'opencode'
    }
  }
  delete environment[MANAGED_DATA_ACCOUNT_RESUME_ENV]
  service.restoreOriginalEnvironment(environment)
  const inherited = { ...process.env }
  service.restoreOriginalEnvironment(inherited)
  for (const key of MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS) {
    const value = inherited[key]
    if (environment[key] === undefined && value !== undefined) {
      environment[key] = value
    }
  }
  if (!provider) {
    return
  }
  if (!supportsManagedDataAccountLaunch(provider)) {
    const accountId = requestedAccountId || service.list(provider).activeAccountId
    if (accountId && accountId !== SYSTEM_DATA_ACCOUNT_RESUME_ID) {
      throw new Error(WINDOWS_DEVIN_ACCOUNT_ERROR)
    }
    return
  }
  const selected =
    requestedOpenCodeEnvironment ??
    managedAccountLaunchEnvironment(service, provider, requestedAccountId)
  if (!selected.XDG_DATA_HOME) {
    if (provider === 'opencode' && requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
      // Later launch checks can't see the consumed request; a bare marker means the System store.
      environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
    }
    return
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
