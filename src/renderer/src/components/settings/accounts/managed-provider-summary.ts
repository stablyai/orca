import type { Translate } from '@/i18n/use-translate'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { getObservedAccountUsage } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../provider-accounts/provider-account-visibility'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function codexNeedsSetup(model: AccountsPaneSectionModel): boolean {
  const identity = model.systemCodexIdentity
  // Unreadable and malformed auth files also report 'none', but still have hasAuth set.
  if (
    !model.codexAccountsLoaded ||
    model.rosterFailed ||
    model.accountRuntime.runtime !== 'host' ||
    model.codexAccounts.accounts.length ||
    !model.systemCodexMissingSignIn ||
    identity?.hasAuth !== false ||
    identity.email ||
    identity.providerAccountId ||
    identity.workspaceLabel ||
    model.codexConfigSyncWarning
  ) {
    return false
  }
  const usage = getObservedAccountUsage(model.codexAccountUsage, {
    accountId: null,
    runtime: 'host',
    wslDistro: null
  })
  // Missing auth returns unavailable. Keep real errors and any retained successful reading.
  const metadata = usage?.usageMetadata
  return (
    usage?.status !== 'ok' &&
    usage?.status !== 'error' &&
    !metadata?.readingAccount &&
    !metadata?.lastSuccessfulSource &&
    !metadata?.apiKeyBilling &&
    (!metadata?.failureKind ||
      metadata.failureKind === 'missing-credentials' ||
      metadata.failureKind === 'cli-unavailable')
  )
}

export function managedProviderSummary(
  model: AccountsPaneSectionModel,
  provider: 'codex' | 'claude',
  t: Translate
) {
  const codex = provider === 'codex'
  const rows = codex ? model.visibleCodexAccounts : model.visibleClaudeAccounts
  const selected = rows.filter((account) =>
    providerAccountIsActiveInView(
      account,
      codex ? model.codexAccounts : model.claudeAccounts,
      model.accountRuntime,
      model.accountVisibilityOptions
    )
  )
  const current = selected[0]
  const loaded = codex ? model.codexAccountsLoaded !== false : model.claudeAccountsLoaded !== false
  const systemActive = loaded && (codex ? model.systemCodexActive : model.systemClaudeActive)
  const usage = codex ? model.codexAccountUsage : model.claudeAccountUsage
  const runtime = model.accountRuntime
  const systemUsage = getObservedAccountUsage(usage, {
    accountId: null,
    runtime: runtime.runtime,
    wslDistro: runtime.wslDistro ?? null
  })
  const warning = codex
    ? model.activeCodexAuthWarning
    : current && 'needsSignIn' in current && current.needsSignIn
  return {
    loaded,
    count: loaded ? rows.length : undefined,
    current:
      selected.length > 1
        ? t('accounts.directory.multiple', '{{value0}} active', { value0: selected.length })
        : current
          ? getManagedAccountPrimaryLabel(current)
          : systemActive
            ? t('auto.components.settings.AccountsPane.f2a265f8c7', 'System default')
            : undefined,
    limits:
      selected.length > 1 || warning
        ? null
        : current
          ? getObservedAccountUsage(usage, {
              accountId: current.id,
              ...getProviderAccountRuntime(current)
            })
          : systemActive
            ? systemUsage
            : null,
    systemUsage,
    systemActive
  }
}
