import type { Translate } from '@/i18n/use-translate'
import { getManagedAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import {
  getProviderAccountRuntime,
  providerAccountIsActiveInView
} from '../../provider-accounts/provider-account-visibility'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { codexSystemDefaultDuplicate } from './codex/accounts-pane-codex-system-default'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function managedProviderSummary(
  model: AccountsPaneSectionModel,
  provider: 'codex' | 'claude',
  t: Translate,
  codexDuplicate?: ReturnType<typeof codexSystemDefaultDuplicate>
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
  const mergedCodexSystem =
    codex && systemActive ? (codexDuplicate ?? codexSystemDefaultDuplicate(model)) : null
  const mergedCodexAccount = mergedCodexSystem?.hideSystemDefaultRow
    ? mergedCodexSystem.duplicateAccount
    : null
  return {
    loaded,
    /** The one saved account in use; none while several lanes use different ones. */
    accountId: selected.length > 1 ? undefined : current?.id,
    count: loaded ? rows.length : undefined,
    current:
      selected.length > 1
        ? t('accounts.directory.multiple', '{{value0}} active', { value0: selected.length })
        : current
          ? getManagedAccountPrimaryLabel(current)
          : mergedCodexAccount
            ? getManagedAccountPrimaryLabel(mergedCodexAccount)
            : systemActive
              ? cliLoginLabel(provider, t)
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
