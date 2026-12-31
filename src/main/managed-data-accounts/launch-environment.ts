import { errorMessage } from '#shared/errors/error-message'
import { VibeTerminalStartupRefusal } from './vibe-terminal-startup-refusal'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { ManagedDataAccountProvider } from '../../shared/agent-accounts/managed-account-types'
import { getManagedDataAccountService, type ManagedDataAccountService } from './service'
import { MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS } from '../../shared/agent-launch/environment/managed-data-account-environment'
import { getAgentLaunchExecutableName } from '../../shared/agent-launch/startup/agent-command-line-intent'
import {
  DataAccountError,
  managedDataAccountResumeEnv,
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID
} from '../../shared/agent-launch/environment/managed-data-account-resume'

export function applyManagedDataAccountEnvironment(
  environment: Record<string, string>,
  options: { launchAgent?: TuiAgent; launchCommand?: string; isWsl?: boolean }
): { museConfigHome?: string } {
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
    return {}
  }
  const agent = options.launchAgent ?? getAgentLaunchExecutableName(options.launchCommand)
  const provider = managedDataProviderOf(agent)
  if (!provider) {
    return {}
  }
  const selected = managedAccountLaunchEnvironment(service, provider, requestedAccountId)
  if (!selected.XDG_DATA_HOME && !selected.VIBE_HOME) {
    if (
      (provider === 'opencode' || provider === 'muse') &&
      requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID
    ) {
      // Later launch checks can't see the consumed request; a bare marker means the System store.
      environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
    }
    return {}
  }
  return overlayManagedDataAccountEnvironment(service, environment, provider, selected)
}

export function overlayManagedDataAccountEnvironment(
  service: ManagedDataAccountService,
  environment: Record<string, string>,
  provider: ManagedDataAccountProvider,
  selected: Record<string, string>
): { museConfigHome?: string } {
  service.captureOriginalEnvironment(environment, selected)
  Object.assign(environment, selected)
  environment.ORCA_DATA_ACCOUNT_DATA_HOME = selected.VIBE_HOME ?? selected.XDG_DATA_HOME
  if (selected.XDG_STATE_HOME) {
    environment.ORCA_DATA_ACCOUNT_STATE_HOME = selected.XDG_STATE_HOME
  }
  if (selected.XDG_CONFIG_HOME) {
    environment.ORCA_DATA_ACCOUNT_CONFIG_HOME = selected.XDG_CONFIG_HOME
  }
  environment.ORCA_DATA_ACCOUNT_PROVIDER = provider
  if (provider === 'opencode') {
    // Clear overrides that could bypass the selected profile's credentials.
    environment.OPENCODE_AUTH_CONTENT = ''
    environment.OPENCODE_DB = 'opencode.db'
  } else if (provider === 'muse') {
    environment.TBH_CREDENTIAL_BACKEND = 'file'
    environment.META_API_KEY = ''
    return selected.XDG_CONFIG_HOME ? { museConfigHome: selected.XDG_CONFIG_HOME } : {}
  }
  return {}
}

export function managedAccountLaunchEnvironment(
  service: ManagedDataAccountService,
  provider: ManagedDataAccountProvider,
  requestedAccountId: string | undefined
): Record<string, string> {
  if (requestedAccountId === SYSTEM_DATA_ACCOUNT_RESUME_ID) {
    return {}
  }
  if (requestedAccountId) {
    try {
      return service.environmentForAccount(provider, requestedAccountId)
    } catch (error) {
      if (provider === 'mistral-vibe') {
        throw new VibeTerminalStartupRefusal(errorMessage(error))
      }
      throw new DataAccountError(
        provider,
        service.profileStatus(provider, requestedAccountId) === 'removed' ? 'removed' : 'unreadable'
      )
    }
  }
  return service.launchEnvironment(provider)
}

export function managedDataProviderOf(agent?: string): ManagedDataAccountProvider | undefined {
  if (
    agent === 'mistral-vibe' ||
    agent === 'vibe' ||
    agent === 'vibe-acp' ||
    agent === 'vibe-app-server'
  ) {
    return 'mistral-vibe'
  }
  if (agent === 'opencode2') {
    return 'opencode'
  }
  return agent === 'opencode' || agent === 'devin' || agent === 'muse' ? agent : undefined
}

export function pinManagedDataAccount(
  env: Record<string, string>,
  provider: ManagedDataAccountProvider,
  resumes: boolean
): string | undefined {
  const service = getManagedDataAccountService()
  const requested = env[MANAGED_DATA_ACCOUNT_RESUME_ENV]
  if (requested) {
    managedAccountLaunchEnvironment(service, provider, requested)
    return requested
  }
  // An unmarked conversation may belong to another account.
  if (resumes) {
    return
  }
  const id = service.list(provider).activeAccountId ?? SYSTEM_DATA_ACCOUNT_RESUME_ID
  env[MANAGED_DATA_ACCOUNT_RESUME_ENV] = id
  return id
}

/** Refuses a History open whose account is gone or unreadable before a tab is written for it. */
export function assertDataAccountUsable(session: { agent: string; filePath?: string }): void {
  const provider = managedDataProviderOf(session.agent)
  const id = managedDataAccountResumeEnv(session)[MANAGED_DATA_ACCOUNT_RESUME_ENV]
  if (provider && id) {
    managedAccountLaunchEnvironment(getManagedDataAccountService(), provider, id)
  }
}

export function withManagedDataAccount(
  config: SleepingAgentLaunchConfig | undefined,
  accountId: string | undefined
): SleepingAgentLaunchConfig | undefined {
  return config && accountId
    ? { ...config, agentEnv: { ...config.agentEnv, [MANAGED_DATA_ACCOUNT_RESUME_ENV]: accountId } }
    : config
}
