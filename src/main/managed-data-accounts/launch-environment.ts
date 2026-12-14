import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'
import { isSharedOpenCodeAccount } from './opencode-shared-store'
import { MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS } from '../../shared/agent-launch/environment/managed-data-account-environment'
import { getAgentLaunchExecutableName } from '../../shared/agent-launch/startup/agent-command-line-intent'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID,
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
      environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
    }
    return { provider, accountId: null }
  }
  const explicitDevinSessions = environment.DEVIN_SESSIONS_DIR
  service.captureOriginalEnvironment(environment, selected)
  Object.assign(environment, selected)
  environment.ORCA_DATA_ACCOUNT_DATA_HOME = selected.XDG_DATA_HOME
  environment.ORCA_DATA_ACCOUNT_STATE_HOME = selected.XDG_STATE_HOME
  environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
  if (provider === 'opencode') {
    environment.OPENCODE_AUTH_CONTENT = ''
    environment.OPENCODE_DB = 'opencode.db'
  }
  if (provider === 'devin') {
    if (explicitDevinSessions) {
      environment.DEVIN_SESSIONS_DIR = explicitDevinSessions
    } else if (selected.DEVIN_SESSIONS_DIR) {
      environment.ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR = selected.DEVIN_SESSIONS_DIR
    }
    if (process.platform === 'win32') {
      environment.APPDATA = selected.XDG_DATA_HOME
    }
  }
  return { provider, accountId }
}

export type ManagedDataLaunchProfile = {
  provider: ManagedDataAccountProvider
  accountId: string | null
}

type LaunchAccountService = Pick<ManagedDataAccountService, 'environmentForAccount' | 'list'>

/** A resumed session's owning store wins; a removed owner falls back to the active account. */
export function managedAccountLaunchEnvironment(
  service: LaunchAccountService,
  provider: ManagedDataAccountProvider,
  requestedAccountId: string | undefined
): Record<string, string> {
  return resolveManagedAccountLaunch(service, provider, requestedAccountId).env
}

function resolveManagedAccountLaunch(
  service: LaunchAccountService,
  provider: ManagedDataAccountProvider,
  requestedAccountId: string | undefined
): { env: Record<string, string>; accountId: string | null } {
  if (requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
    return { env: {}, accountId: null }
  }
  const state = service.list(provider)
  if (requestedAccountId === SHARED_OPENCODE_DATA_ACCOUNT_RESUME_ID) {
    const active = state.accounts.find((a) => a.id === state.activeAccountId)
    if (!active || (provider === 'opencode' && !isSharedOpenCodeAccount(active))) {
      const name = provider === 'devin' ? 'Devin' : 'OpenCode'
      throw new Error(`Select a saved ${name} account to resume this shared conversation.`)
    }
    return { env: service.environmentForAccount(provider, active.id, state), accountId: active.id }
  }
  if (requestedAccountId) {
    try {
      return {
        env: service.environmentForAccount(provider, requestedAccountId, state, { legacy: true }),
        accountId: requestedAccountId
      }
    } catch {
      // Removed owner.
    }
  }
  const accountId = state.activeAccountId
  return accountId
    ? { env: service.environmentForAccount(provider, accountId, state), accountId }
    : { env: {}, accountId: null }
}
