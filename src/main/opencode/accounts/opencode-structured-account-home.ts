import {
  isLegacyAgentSessionAccountHome,
  type OpenCodeAgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../../managed-data-accounts/service'
import { captureManagedDataAccountOriginalEnvironment } from '../../../shared/agent-launch/environment/managed-data-account-environment'
import type { AcpAccountBinding } from '../../acp/launch/acp-account-binding'

type AccountReader = Pick<
  ManagedDataAccountService,
  'list' | 'restoreOriginalEnvironment' | 'environmentForAccount'
>

function restoredEnvironment(
  environment: NodeJS.ProcessEnv,
  managedAccounts: Pick<AccountReader, 'restoreOriginalEnvironment'>
): Record<string, string | undefined> {
  const copy = { ...environment }
  managedAccounts.restoreOriginalEnvironment(copy)
  delete copy.ORCA_DATA_ACCOUNT_PROVIDER
  delete copy.ORCA_DATA_ACCOUNT_DATA_HOME
  delete copy.ORCA_DATA_ACCOUNT_STATE_HOME
  delete copy.ORCA_DATA_ACCOUNT_ORIGINAL_ENV
  return copy
}

function definedEnvironment(
  environment: Record<string, string | undefined>
): Record<string, string> {
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(environment)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return defined
}

export function resolveStructuredOpenCodeAccountHome(input: {
  managedAccounts: AccountReader
}): OpenCodeAgentSessionAccountHome {
  const selected = input.managedAccounts.list('opencode').activeAccountId
  if (selected) {
    input.managedAccounts.environmentForAccount('opencode', selected)
    return { kind: 'opencode', locator: { kind: 'managed', managedProfileId: selected } }
  }
  return { kind: 'opencode', locator: { kind: 'unmanaged' } }
}

/** Resolve on the current host and apply after inherited overlays. */
export function environmentForStructuredOpenCodeAccountHome(
  binding: OpenCodeAgentSessionAccountHome,
  input: {
    managedAccounts: Pick<AccountReader, 'environmentForAccount' | 'restoreOriginalEnvironment'>
    baseEnvironment: NodeJS.ProcessEnv
  }
): Record<string, string> {
  const environment = restoredEnvironment(input.baseEnvironment, input.managedAccounts)
  const locator = binding.locator
  if (locator.kind === 'unmanaged') {
    return definedEnvironment(environment)
  }
  const host = definedEnvironment(environment)
  const selected = input.managedAccounts.environmentForAccount('opencode', locator.managedProfileId)
  // Snapshot host XDG before the managed overlay so shell tools can restore it (#71208).
  captureManagedDataAccountOriginalEnvironment(host)
  delete host.XDG_DATA_HOME
  delete host.XDG_STATE_HOME
  delete host.OPENCODE_DB
  delete host.OPENCODE_AUTH_CONTENT
  return {
    ...host,
    ...selected,
    ORCA_DATA_ACCOUNT_DATA_HOME: selected.XDG_DATA_HOME,
    ORCA_DATA_ACCOUNT_STATE_HOME: selected.XDG_STATE_HOME,
    ORCA_DATA_ACCOUNT_PROVIDER: 'opencode'
  }
}

export function openCodeAcpAccountBinding(
  managedAccounts: () => AccountReader = getManagedDataAccountService
): AcpAccountBinding {
  return {
    pin: { accountLocatorKind: 'opencode' },
    recordsLaunchHome: true,
    resolve: async () =>
      resolveStructuredOpenCodeAccountHome({ managedAccounts: managedAccounts() }),
    environment: (home, env) => {
      if (isLegacyAgentSessionAccountHome(home)) {
        throw new Error('OpenCode chat requires a pinned data account')
      }
      return environmentForStructuredOpenCodeAccountHome(home, {
        managedAccounts: managedAccounts(),
        baseEnvironment: env
      })
    }
  }
}
