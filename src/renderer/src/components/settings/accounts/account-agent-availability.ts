import { getObservedAccountUsage } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { AccountAgentInventory, AccountsPaneSectionModel } from './accounts-pane-types'

export type AccountSetupStatus = 'checking' | 'uninstalled'

/** Unknown inventory (including older servers) cannot establish that an agent is missing. */
export function accountSetupStatus(
  inventory: AccountAgentInventory | undefined,
  provider: 'claude' | 'codex' | 'opencode' | 'devin'
): AccountSetupStatus | undefined {
  if (inventory === 'checking') {
    return 'checking'
  }
  if (!inventory) {
    return undefined
  }
  if (
    inventory.has(provider) ||
    (provider === 'claude' && inventory.has('claude-agent-teams')) ||
    (provider === 'opencode' && inventory.has('opencode2'))
  ) {
    return undefined
  }
  return 'uninstalled'
}

export function managedAccountSetupStatus(
  model: AccountsPaneSectionModel,
  provider: 'claude' | 'codex'
): AccountSetupStatus | undefined {
  // A host inventory says nothing about a separate WSL distro.
  if (model.accountRuntime.runtime !== 'host') {
    return undefined
  }
  const status = accountSetupStatus(model.agentInventory, provider)
  if (!status) {
    return undefined
  }
  const codex = provider === 'codex'
  const roster = codex ? model.codexAccounts : model.claudeAccounts
  const loaded = codex ? model.codexAccountsLoaded : model.claudeAccountsLoaded
  if (loaded === false || roster.accounts.length || roster.activeAccountId !== null) {
    return undefined
  }
  if (codex) {
    const identity = model.systemCodexIdentity
    if (
      identity?.hasAuth ||
      (identity && identity.authKind !== 'none') ||
      model.codexConfigSyncWarning
    ) {
      return undefined
    }
  } else if (
    model.claudeAccounts.systemDefaultHasAuth ||
    model.claudeAccounts.systemDefaultEmail ||
    model.claudeAccounts.systemDefaultNeedsSignIn === 'expired'
  ) {
    return undefined
  }
  // A missing login supersedes a cached reading from before the agent was removed.
  const missing = codex
    ? model.systemCodexMissingSignIn
    : model.claudeAccounts.systemDefaultNeedsSignIn === 'missing'
  if (missing) {
    return status
  }
  const usage = getObservedAccountUsage(
    codex ? model.codexAccountUsage : model.claudeAccountUsage,
    {
      accountId: null,
      runtime: 'host',
      wslDistro: null
    }
  )
  const failure = usage?.usageMetadata?.failureKind
  const hasCredentials =
    usage?.status === 'ok' ||
    usage?.usageMetadata?.apiKeyBilling ||
    failure === 'missing-scope' ||
    failure === 'no-subscription' ||
    failure === 'stale-token' ||
    failure === 'refreshable-credentials-without-token' ||
    failure === 'delegated-refresh-required'
  return hasCredentials ? undefined : status
}
